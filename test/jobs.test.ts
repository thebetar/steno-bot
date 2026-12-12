import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FileTooBig, JobRunner, type ChatIO, type Job, type JobRunnerDeps } from "../src/jobs.ts";
import { SummaryError } from "../src/summarize.ts";
import type { Transcript } from "../src/transcribe.ts";
import { tmpDir } from "./helpers.ts";

type Event = ["send" | "edit", number, string] | ["doc", number, string, Buffer];

class FakeIO implements ChatIO {
  events: Event[] = [];
  nextId = 100;
  downloaded: string[] = [];
  downloadError: Error | undefined;

  async sendText(chatId: number, text: string) {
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
    ...over,
  });
  return { runner, io, seen, root };
}

const job = (): Job => ({ chatId: 7, messageId: 1, fileId: "F", suffix: ".ogg" });

test("happy path: status updates, summary, transcript, temp cleaned", async () => {
  const { runner, io, seen, root } = make();
  await runner.submit(job());
  await runner.process(job());
  const t = io.texts();
  assert.equal(t[0], "Received. Starting shortly.");
  assert.ok(t.includes("Transcribing... This can take a while."));
  assert.ok(t.some((x) => x.startsWith("Summarising (Dutch")));
  assert.ok(t.includes("Summary (Dutch):\n\nSamenvatting in Dutch"));
  assert.ok(t.includes("Transcript:\n\nHallo allemaal."));
  assert.ok(t.at(-1)!.startsWith("Done (Dutch"));
  assert.equal(existsSync(seen[0]!), false);
  assert.deepEqual(readdirSync(path.join(root, "tmp")), []);
});

test("summary failure still sends the transcript", async () => {
  const { runner, io } = make({ summarize: async () => { throw new SummaryError("claude timed out after 600 s"); } });
  await runner.process(job());
  assert.ok(io.texts().some((x) => x.includes("Summary unavailable: claude timed out")));
  assert.ok(io.texts().includes("Transcript:\n\nHallo allemaal."));
});

test("no speech", async () => {
  const { runner, io } = make({ transcribe: async () => ({ ...NL, text: "  " }) });
  await runner.process(job());
  assert.equal(io.texts().at(-1), "No speech found in this recording.");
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
  const docs = io.events.filter((e) => e[0] === "doc");
  assert.equal(docs[0]?.[2], "transcript.txt");
  assert.equal((docs[0]?.[3] as Buffer).toString().trim(), long.trim());
  assert.ok(io.texts().every((t) => t.length <= 4096));
});

test("email is sent after the Telegram reply", async () => {
  const sent: [string, string][] = [];
  const { runner, io } = make({ getEmail: () => "me@example.com", sendEmail: async (to, _s, body) => { sent.push([to, body]); } });
  await runner.process(job());
  assert.equal(sent[0]![0], "me@example.com");
  assert.ok(sent[0]![1].includes("Samenvatting in Dutch") && sent[0]![1].includes("Hallo allemaal."));
  assert.equal(io.texts().at(-1), "Also emailed to me@example.com.");
});

test("email failure is reported and does not block the reply", async () => {
  const { runner, io } = make({ getEmail: () => "me@example.com", sendEmail: async () => { throw new Error("connection refused"); } });
  await runner.process(job());
  assert.ok(io.texts().includes("Transcript:\n\nHallo allemaal."));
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
  const worker = runner.runForever();
  await runner.submit(job());
  while (!started) await new Promise((r) => setTimeout(r, 5));
  await runner.submit(job());
  await runner.submit(job());
  assert.ok(io.texts().includes("Queued. 1 recording(s) ahead of this one."));
  assert.ok(io.texts().includes("Queued. 2 recording(s) ahead of this one."));
  release();
  await runner.whenIdle();
  assert.equal(io.texts().filter((t) => t === "Done (English, 1 s).").length, 3);
  runner.stop();
  await worker;
});

test("worker survives unexpected errors", async () => {
  const { runner, io } = make();
  const original = runner.process.bind(runner);
  let n = 0;
  runner.process = async (j: Job) => {
    if (++n === 1) throw new Error("boom");
    await original(j);
  };
  const worker = runner.runForever();
  await runner.submit(job());
  await runner.submit(job());
  await runner.whenIdle();
  assert.ok(io.texts().includes("Something went wrong while processing this recording."));
  assert.ok(io.texts().some((t) => t.startsWith("Done")));
  runner.stop();
  await worker;
});
