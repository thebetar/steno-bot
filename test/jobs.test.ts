import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FileTooBig, JobRunner, type ChatIO, type Job, type JobRunnerDeps } from "../src/jobs.ts";
import { SummaryError } from "../src/summarize.ts";
import type { Attachment } from "../src/formatting.ts";
import type { Transcript } from "../src/transcribe.ts";
import { tmpDir } from "./helpers.ts";

type Event = ["send" | "edit", number, string] | ["doc", number, string, Buffer];

class FakeIO implements ChatIO {
  events: Event[] = [];
  nextId = 100;
  downloaded: string[] = [];
  downloadError: Error | undefined;

  async sendText(chatId: number, text: string, _replyTo?: number) {
    this.events.push(["send", chatId, text]);
    return ++this.nextId;
  }
  async editText(chatId: number, _id: number, text: string) {
    this.events.push(["edit", chatId, text]);
  }
  async sendDocument(chatId: number, filename: string, data: Buffer) {
    this.events.push(["doc", chatId, filename, data]);
  }
  async download(_fileId: string, dest: string) {
    if (this.downloadError) throw this.downloadError;
    writeFileSync(dest, "audio");
    this.downloaded.push(dest);
  }
  texts(): string[] {
    return this.events.filter((e) => e[0] !== "doc").map((e) => e[2]);
  }
  docs(): { filename: string; text: string }[] {
    return this.events.flatMap((e) => (e[0] === "doc" ? [{ filename: e[2], text: e[3].toString("utf8") }] : []));
  }
}

const NL: Transcript = { text: "Hallo allemaal.", language: "nl", languageName: "Dutch", durationSec: 42 };

function make(over: Partial<JobRunnerDeps> = {}) {
  const io = new FakeIO();
  const seen: string[] = [];
  const root = tmpDir();
  const runner = new JobRunner({
    io,
    transcribe: async (input) => {
      assert.ok(existsSync(input));
      seen.push(input);
      return NL;
    },
    summarize: async (_t, lang) => `Samenvatting in ${lang}`,
    getEmail: () => undefined,
    tempRoot: path.join(root, "tmp"),
    now: () => new Date(2026, 11, 12, 14, 30),
    ...over,
  });
  return { runner, io, seen, root };
}

const job = (): Job => ({ chatId: 7, messageId: 1, fileId: "F", suffix: ".ogg" });

test("happy path: status, summary message, transcript always as .txt, temp cleaned", async () => {
  const { runner, io, seen, root } = make();
  await runner.submit(job());
  await runner.whenIdle();
  const t = io.texts();
  assert.equal(t[0], "Received. Starting shortly.");
  assert.ok(t.includes("Transcribing... This can take a while."));
  assert.ok(t.some((x) => x.startsWith("Summarising (Dutch")));
  assert.ok(t.includes("Summary (Dutch):\n\nSamenvatting in Dutch"));
  assert.ok(!t.some((x) => x.includes("Hallo allemaal."))); // never inline
  assert.deepEqual(io.docs(), [{ filename: "transcript-2026-12-12-1430.txt", text: "Hallo allemaal.\n" }]);
  assert.ok(t.at(-1)!.startsWith("Done (Dutch"));
  assert.equal(existsSync(seen[0]!), false);
  assert.deepEqual(readdirSync(path.join(root, "tmp")), []);
});

test("summary failure still sends the transcript", async () => {
  const { runner, io } = make({ summarize: async () => { throw new SummaryError("claude timed out after 600 s"); } });
  await runner.process(job());
  assert.ok(io.texts().some((x) => x.includes("Summary unavailable: claude timed out")));
  assert.deepEqual(io.docs().map((d) => d.text), ["Hallo allemaal.\n"]);
  assert.ok(io.texts().at(-1)!.startsWith("Done"));
});

test("no speech", async () => {
  const { runner, io } = make({ transcribe: async () => ({ ...NL, text: "  " }) });
  await runner.process(job());
  assert.equal(io.texts().at(-1), "No speech found in this recording.");
  assert.deepEqual(io.docs(), []); // no empty file
});

test("transcription error is reported and temp files removed", async () => {
  const { runner, io, root } = make({ transcribe: async () => { throw new Error("bad audio"); } });
  await runner.process(job());
  assert.match(io.texts().at(-1)!, /Transcription failed/);
  assert.equal(existsSync(io.downloaded[0]!), false);
  assert.deepEqual(readdirSync(path.join(root, "tmp")), []);
});

test("too big at download time", async () => {
  const { runner, io, seen } = make();
  io.downloadError = new FileTooBig();
  await runner.process(job());
  assert.match(io.texts().at(-1)!, /20 MB/);
  assert.deepEqual(seen, []);
});

test("long transcript is sent as a file, all messages within limits", async () => {
  const long = "Lorem ipsum dolor. ".repeat(400);
  const { runner, io } = make({ transcribe: async () => ({ ...NL, text: long, languageName: "English", language: "en" }) });
  await runner.process(job());
  assert.equal(io.docs()[0]?.text.trim(), long.trim());
  assert.ok(io.texts().every((t) => t.length <= 4096));
});

test("email: summary in the body, transcript as the same .txt attachment", async () => {
  const sent: [string, string, Attachment][] = [];
  const { runner, io } = make({ getEmail: () => "me@example.com", sendEmail: async (to, _s, body, att) => { sent.push([to, body, att]); } });
  await runner.process(job());
  const [to, body, att] = sent[0]!;
  assert.equal(to, "me@example.com");
  assert.ok(body.includes("Samenvatting in Dutch") && !body.includes("Hallo allemaal."));
  assert.equal(att.filename, "transcript-2026-12-12-1430.txt");
  assert.equal(att.data.toString("utf8"), "Hallo allemaal.\n");
  assert.equal(io.texts().at(-1), "Also emailed to me@example.com.");
});

test("email after a failed summary says so and still attaches the transcript", async () => {
  const sent: [string, Attachment][] = [];
  const { runner } = make({
    summarize: async () => { throw new SummaryError("claude timed out after 600 s"); },
    getEmail: () => "me@example.com",
    sendEmail: async (_to, _s, body, att) => { sent.push([body, att]); },
  });
  await runner.process(job());
  assert.match(sent[0]![0], /Summary unavailable: claude timed out/);
  assert.equal(sent[0]![1].data.toString("utf8"), "Hallo allemaal.\n");
});

test("the transcript file is still sent when the summary message fails", async () => {
  const { runner, io } = make();
  const original = io.sendText.bind(io);
  io.sendText = async (chatId: number, text: string, replyTo?: number) => {
    if (text.startsWith("Summary")) throw new Error("network down");
    return original(chatId, text, replyTo);
  };
  await runner.process(job());
  assert.equal(io.docs().length, 1);
  assert.equal(io.texts().at(-1), "Sending the results failed.");
});

test("email failure is reported and does not block the reply", async () => {
  const { runner, io } = make({ getEmail: () => "me@example.com", sendEmail: async () => { throw new Error("connection refused"); } });
  await runner.process(job());
  assert.equal(io.docs().length, 1);
  assert.match(io.texts().at(-1)!, /^Email to me@example.com failed: connection refused/);
});

test("queue positions; commands stay responsive while a job runs", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started = false;
  const { runner, io } = make({
    transcribe: async () => {
      started = true;
      await gate;
      return { ...NL, text: "Hi.", language: "en", languageName: "English", durationSec: 1 };
    },
  });
  await runner.submit(job());
  while (!started) await new Promise((r) => setTimeout(r, 5));
  await runner.submit(job());
  await runner.submit(job());
  assert.ok(io.texts().includes("Queued. 1 recording(s) ahead of this one."));
  assert.ok(io.texts().includes("Queued. 2 recording(s) ahead of this one."));
  release();
  await runner.whenIdle();
  assert.equal(io.texts().filter((t) => t === "Done (English, 1 s).").length, 3);
});

test("worker survives unexpected errors", async () => {
  const { runner, io } = make();
  const original = runner.process.bind(runner);
  let n = 0;
  runner.process = async (j: Job) => {
    if (++n === 1) throw new Error("boom");
    await original(j);
  };
  await runner.submit(job());
  await runner.submit(job());
  await runner.whenIdle();
  assert.ok(io.texts().includes("Something went wrong while processing this recording."));
  assert.ok(io.texts().some((t) => t.startsWith("Done")));
});

test("stop drops waiting jobs and waits for the running one", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let runs = 0;
  const { runner } = make({ transcribe: async () => { runs++; await gate; return NL; } });
  await runner.submit(job());
  await runner.submit(job());
  const stopped = runner.stop();
  release();
  await stopped;
  assert.equal(runs, 1);
  assert.equal(runner.pending, 0);
});
