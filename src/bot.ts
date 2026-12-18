// Telegram wiring (grammY): access control, commands, audio intake, worker.

import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Bot, GrammyError, HttpError, InputFile, type Api, type Context, type NextFunction } from "grammy";
import type { BotFullInfo, Message } from "grammy/types";
import { normalizeEmail } from "./addresses.ts";
import { emailEnabled, type Settings } from "./config.ts";
import { defaultSubject, sendTextEmail } from "./emailer.ts";
import { FileTooBig, JobRunner, type ChatIO } from "./jobs.ts";
import { logger } from "./log.ts";
import { ChatStore } from "./store.ts";
import { Summarizer } from "./summarize.ts";
import { Transcriber, type Transcript } from "./transcribe.ts";
import path from "node:path";

const log = logger("bot");

export const TELEGRAM_DOWNLOAD_LIMIT = 20 * 1024 * 1024;

export const HELP_TEXT = `Send me a voice message, audio file or video note in English, Dutch or Polish.
I transcribe it on my own computer and send you a short summary, with the full transcript as a .txt file.

Commands:
/email you@example.com - also email results to this address
/email off - stop emailing
/email - show the current address
/help - this message

Files can be at most 20 MB (a Telegram limit). One recording is processed at a time; long recordings can take a while.`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry Telegram calls on flood control (429) and transient network errors. */
export async function withRetries<T>(call: () => Promise<T>, attempts = 4, sleepFn = sleep): Promise<T> {
  let delay = 2000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (attempt >= attempts) throw err;
      if (err instanceof GrammyError) {
        if (err.error_code !== 429) throw err;
        await sleepFn((err.parameters.retry_after ?? 5) * 1000);
      } else if (err instanceof HttpError) {
        await sleepFn(delay);
        delay *= 2;
      } else {
        throw err;
      }
    }
  }
}

function replyParams(replyTo?: number) {
  return replyTo === undefined ? {} : { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } };
}

/** Adapter between the job runner and the Telegram Bot API. */
export class TelegramIO implements ChatIO {
  private readonly api: Api;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(api: Api, token: string, fetchFn: typeof fetch = fetch) {
    this.api = api;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async sendText(chatId: number, text: string, replyTo?: number): Promise<number | undefined> {
    const msg = await withRetries(() => this.api.sendMessage(chatId, text, replyParams(replyTo)));
    return msg.message_id;
  }

  async editText(chatId: number, messageId: number, text: string): Promise<void> {
    try {
      await withRetries(() => this.api.editMessageText(chatId, messageId, text));
    } catch (err) {
      if (!(err instanceof GrammyError && /not modified/i.test(err.description))) throw err;
    }
  }

  async sendDocument(chatId: number, filename: string, data: Buffer, caption?: string, replyTo?: number): Promise<void> {
    await withRetries(() =>
      this.api.sendDocument(chatId, new InputFile(data, filename), { ...(caption ? { caption } : {}), ...replyParams(replyTo) }),
    );
  }

  async download(fileId: string, dest: string): Promise<void> {
    let filePath: string | undefined;
    try {
      filePath = (await withRetries(() => this.api.getFile(fileId))).file_path;
    } catch (err) {
      if (err instanceof GrammyError && /too big/i.test(err.description)) throw new FileTooBig();
      throw err;
    }
    if (!filePath) throw new Error("Telegram returned no file path");
    // The URL contains the bot token: never log it or put it in an error message.
    const url = `https://api.telegram.org/file/bot${this.token}/${filePath}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, { signal: AbortSignal.timeout(10 * 60_000) });
    } catch (err) {
      throw new Error(`download failed (${(err as Error).name})`);
    }
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    let received = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > TELEGRAM_DOWNLOAD_LIMIT + 1024 * 1024) cb(new FileTooBig());
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), cap, createWriteStream(dest, { mode: 0o600 }));
    } catch (err) {
      await rm(dest, { force: true });
      if (err instanceof FileTooBig) throw err;
      throw new Error(`download failed (${(err as Error).name})`);
    }
  }
}

export interface AudioInfo {
  fileId: string;
  fileSize: number | undefined;
  suffix: string;
}

/** Only use the extension of a user-supplied name, and only if it is harmless. */
export function safeSuffix(fileName: string | undefined, fallback: string): string {
  const m = fileName ? /\.([A-Za-z0-9]{1,8})$/.exec(fileName) : null;
  return m ? `.${m[1]!.toLowerCase()}` : fallback;
}

export function extractAudio(msg: Message): AudioInfo | undefined {
  if (msg.voice) return { fileId: msg.voice.file_id, fileSize: msg.voice.file_size, suffix: ".ogg" };
  if (msg.video_note) return { fileId: msg.video_note.file_id, fileSize: msg.video_note.file_size, suffix: ".mp4" };
  if (msg.audio) return { fileId: msg.audio.file_id, fileSize: msg.audio.file_size, suffix: safeSuffix(msg.audio.file_name, ".audio") };
  const doc = msg.document;
  if (doc && (doc.mime_type ?? "").startsWith("audio/")) {
    return { fileId: doc.file_id, fileSize: doc.file_size, suffix: safeSuffix(doc.file_name, ".audio") };
  }
  return undefined;
}

export function tooBigText(size: number): string {
  const mb = (size / (1024 * 1024)).toFixed(1);
  return `This file is ${mb} MB. Telegram only lets bots download files up to 20 MB, so I can't fetch it. ` +
    "Please send a shorter recording, or compress it (for example as a voice message, or a low-bitrate MP3/Opus file).";
}

export interface TranscriberLike {
  transcribe(input: string, workDir: string): Promise<Transcript>;
  problems(): string[];
}

export interface AppDeps {
  transcriber?: TranscriberLike;
  botInfo?: BotFullInfo;
  fetchFn?: typeof fetch;
}

export interface App {
  bot: Bot;
  runner: JobRunner;
  store: ChatStore;
  transcriber: TranscriberLike;
}

export function createApp(settings: Settings, deps: AppDeps = {}): App {
  const bot = new Bot(settings.telegramBotToken, {
    ...(deps.botInfo ? { botInfo: deps.botInfo } : {}),
    client: { timeoutSeconds: 120 },
  });
  const store = new ChatStore(path.join(settings.dataDir, "chats.json"));
  const transcriber: TranscriberLike = deps.transcriber ?? new Transcriber({
    ffmpegBin: settings.ffmpegBin,
    whisperBin: settings.whisperBin,
    langdetectBin: settings.whisperLangdetectBin,
    modelPath: settings.whisperModelPath,
    threads: settings.whisperThreads,
    timeoutMs: settings.whisperTimeoutSec * 1000,
  });
  const summarizer = new Summarizer({
    claudeBin: settings.claudeBin,
    model: settings.claudeModel,
    timeoutMs: settings.claudeTimeoutSec * 1000,
    workDir: path.join(settings.dataDir, "claude-work"),
    oauthToken: settings.claudeOauthToken,
  });
  const runner = new JobRunner({
    io: new TelegramIO(bot.api, settings.telegramBotToken, deps.fetchFn),
    transcribe: (input, work) => transcriber.transcribe(input, work),
    summarize: (text, lang) => summarizer.summarize(text, lang),
    getEmail: (chatId) => store.getEmail(chatId),
    sendEmail: emailEnabled(settings)
      ? (to, subject, body, attachment) => sendTextEmail(settings, to, subject, body, attachment)
      : undefined,
    tempRoot: path.join(settings.dataDir, "tmp"),
    subject: () => defaultSubject(),
  });

  // Runs before every other handler; stops updates from users not on the list.
  bot.use(async (ctx: Context, next: NextFunction) => {
    const user = ctx.from;
    if (user && settings.allowedUserIds.has(user.id)) {
      await next();
      return;
    }
    if (user) {
      log.info(`Refused update from user id ${user.id}`);
      if (ctx.chat?.type === "private") {
        try {
          await ctx.reply(`Sorry, this is a private bot. Your Telegram user ID is ${user.id}.`);
        } catch (err) {
          log.warn("Could not send refusal:", (err as Error).message);
        }
      }
    }
    // Not calling next(): nothing else runs, nothing is downloaded.
  });

  bot.command(["start", "help"], (ctx) => ctx.reply(HELP_TEXT));

  bot.command("email", async (ctx) => {
    const chatId = ctx.chat.id;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);
    if (args.length === 0) {
      const current = store.getEmail(chatId);
      await ctx.reply(current
        ? `Results are also emailed to ${current}. Use /email off to stop.`
        : "No email address set. Use /email you@example.com to add one.");
      return;
    }
    if (args.length === 1 && args[0]!.toLowerCase() === "off") {
      store.setEmail(chatId, undefined);
      await ctx.reply("Email turned off. Results only come here now.");
      return;
    }
    if (!emailEnabled(settings)) {
      await ctx.reply("Email is not configured on the server, so I can't send email.");
      return;
    }
    const address = args.length === 1 ? normalizeEmail(args[0]) : undefined;
    if (!address) {
      await ctx.reply("That doesn't look like a valid email address. Example: /email you@example.com");
      return;
    }
    store.setEmail(chatId, address);
    await ctx.reply(`Results will also be emailed to ${address}.`);
  });

  bot.on(["message:voice", "message:audio", "message:video_note", "message:document"], async (ctx) => {
    const msg = ctx.message;
    const info = extractAudio(msg);
    if (!info) {
      await ctx.reply("Please send an audio file, voice message or video note.");
      return;
    }
    if (info.fileSize !== undefined && info.fileSize > TELEGRAM_DOWNLOAD_LIMIT) {
      await ctx.reply(tooBigText(info.fileSize));
      return;
    }
    await runner.submit({ chatId: msg.chat.id, messageId: msg.message_id, fileId: info.fileId, suffix: info.suffix });
  });

  bot.on("message", (ctx) => ctx.reply("Send me a voice message or audio file. /help shows what I can do."));

  bot.catch((err) => {
    log.error("Error while handling an update:", err.error);
  });

  return { bot, runner, store, transcriber };
}
