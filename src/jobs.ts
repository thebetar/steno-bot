// The job queue: one recording at a time. All heavy work runs in subprocesses,
// so the event loop (and thus the bot's commands) stays responsive.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { buildEmailBody, buildReply, formatDuration, type Attachment, type Reply } from "./formatting.ts";
import { logger } from "./log.ts";
import type { Transcript } from "./transcribe.ts";

const log = logger("jobs");

/** Telegram refused the download because the file exceeds the bot limit. */
export class FileTooBig extends Error {
  override name = "FileTooBig";
}

export interface Job {
  chatId: number;
  messageId: number;
  fileId: string;
  suffix: string;
  statusMessageId?: number;
}

export interface ChatIO {
  sendText(chatId: number, text: string, replyTo?: number): Promise<number | undefined>;
  editText(chatId: number, messageId: number, text: string): Promise<void>;
  sendDocument(chatId: number, filename: string, data: Buffer, caption?: string, replyTo?: number): Promise<void>;
  download(fileId: string, dest: string): Promise<void>;
}

export interface JobRunnerDeps {
  io: ChatIO;
  transcribe: (input: string, workDir: string) => Promise<Transcript>;
  summarize: (text: string, languageName: string) => Promise<string>;
  getEmail: (chatId: number) => string | undefined;
  sendEmail?: ((to: string, subject: string, body: string, attachment: Attachment) => Promise<void>) | undefined;
  tempRoot: string;
  subject?: () => string;
  /** Clock, for the transcript file name (tests replace it). */
  now?: () => Date;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 300) || err.name;
  return String(err).slice(0, 300);
}

export class JobRunner {
  private readonly d: JobRunnerDeps;
  private readonly queue: Job[] = [];
  private wake: (() => void) | undefined;
  private idleWaiters: (() => void)[] = [];
  private busy = false;
  private stopped = false;

  constructor(deps: JobRunnerDeps) {
    this.d = deps;
  }

  get tempRoot(): string {
    return this.d.tempRoot;
  }

  /** Jobs waiting or running. */
  get pending(): number {
    return this.queue.length + (this.busy ? 1 : 0);
  }

  async submit(job: Job): Promise<void> {
    const ahead = this.pending;
    const text = ahead > 0 ? `Queued. ${ahead} recording(s) ahead of this one.` : "Received. Starting shortly.";
    job.statusMessageId = await this.d.io.sendText(job.chatId, text, job.messageId);
    this.queue.push(job);
    this.wake?.();
  }

  /** Resolves when the queue is empty and nothing is running. */
  whenIdle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  async runForever(): Promise<void> {
    while (!this.stopped) {
      const job = this.queue.shift();
      if (!job) {
        for (const w of this.idleWaiters.splice(0)) w();
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = undefined;
        continue;
      }
      this.busy = true;
      try {
        await this.process(job);
      } catch (err) {
        log.error("Unexpected error while processing a job:", err);
        await this.safeSend(job.chatId, "Something went wrong while processing this recording.", job.messageId);
      } finally {
        this.busy = false;
      }
    }
  }

  private async status(job: Job, text: string): Promise<void> {
    try {
      if (job.statusMessageId !== undefined) await this.d.io.editText(job.chatId, job.statusMessageId, text);
      else job.statusMessageId = await this.d.io.sendText(job.chatId, text, job.messageId);
    } catch (err) {
      log.warn("Could not update status message:", errorText(err));
    }
  }

  private async safeSend(chatId: number, text: string, replyTo?: number): Promise<boolean> {
    try {
      await this.d.io.sendText(chatId, text, replyTo);
      return true;
    } catch (err) {
      log.warn("Could not send a message:", errorText(err));
      return false;
    }
  }

  async process(job: Job): Promise<void> {
    mkdirSync(this.d.tempRoot, { recursive: true, mode: 0o700 });
    const work = mkdtempSync(path.join(this.d.tempRoot, "job-"));
    let transcript: Transcript | undefined;
    try {
      transcript = await this.downloadAndTranscribe(job, work);
    } finally {
      // The audio is not needed any more, whatever happened.
      rmSync(work, { recursive: true, force: true });
    }
    if (!transcript) return;
    if (!transcript.text.trim()) {
      await this.status(job, "No speech found in this recording.");
      return;
    }

    await this.status(job, `Summarising (${transcript.languageName}, ${formatDuration(transcript.durationSec)})...`);
    let summary: string | undefined;
    let summaryError: string | undefined;
    try {
      summary = await this.d.summarize(transcript.text, transcript.languageName);
    } catch (err) {
      summaryError = errorText(err);
      log.warn("Summarising failed:", summaryError);
    }
    const reply = buildReply(summary, transcript.text, transcript.languageName, (this.d.now ?? (() => new Date()))(), summaryError);
    await this.sendResults(job, transcript, reply);
    await this.maybeEmail(job, transcript, summary, summaryError, reply.attachment);
  }

  private async downloadAndTranscribe(job: Job, work: string): Promise<Transcript | undefined> {
    const audio = path.join(work, `input${job.suffix}`);
    await this.status(job, "Downloading...");
    try {
      await this.d.io.download(job.fileId, audio);
    } catch (err) {
      if (err instanceof FileTooBig) {
        await this.status(job, "This file is larger than 20 MB, the most a Telegram bot can download. Please send a shorter or more compressed recording.");
      } else {
        log.warn("Download failed:", errorText(err));
        await this.status(job, "Downloading the file from Telegram failed. Please try again.");
      }
      return undefined;
    }
    await this.status(job, "Transcribing... This can take a while.");
    try {
      return await this.d.transcribe(audio, work);
    } catch (err) {
      log.error("Transcription failed:", errorText(err));
      await this.status(job, "Transcription failed. Is this a valid audio file?");
      return undefined;
    }
  }

  private async sendResults(job: Job, t: Transcript, reply: Reply): Promise<void> {
    let ok = true;
    try {
      for (const text of reply.messages) await this.d.io.sendText(job.chatId, text, job.messageId);
    } catch (err) {
      ok = false;
      log.error("Sending the summary to Telegram failed:", errorText(err));
    }
    // The transcript file goes out even if the summary message failed.
    try {
      const caption = `Full transcript (${t.languageName}, ${formatDuration(t.durationSec)})`;
      await this.d.io.sendDocument(job.chatId, reply.attachment.filename, reply.attachment.data, caption, job.messageId);
    } catch (err) {
      ok = false;
      log.error("Sending the transcript file to Telegram failed:", errorText(err));
    }
    await this.status(job, ok ? `Done (${t.languageName}, ${formatDuration(t.durationSec)}).` : "Sending the results failed.");
  }

  private async maybeEmail(
    job: Job, t: Transcript, summary: string | undefined, summaryError: string | undefined, attachment: Attachment,
  ): Promise<void> {
    const address = this.d.getEmail(job.chatId);
    if (!address || !this.d.sendEmail) return;
    const body = buildEmailBody(summary, t.languageName, t.durationSec, attachment.filename, summaryError);
    try {
      await this.d.sendEmail(address, (this.d.subject ?? (() => "Transcript"))(), body, attachment);
    } catch (err) {
      log.warn("Email failed:", err instanceof Error ? err.name : "error");
      await this.safeSend(job.chatId, `Email to ${address} failed: ${errorText(err)}`);
      return;
    }
    await this.safeSend(job.chatId, `Also emailed to ${address}.`);
  }
}
