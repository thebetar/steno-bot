import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import type { Runner } from "../src/audio.ts";
import type { RunOptions, RunResult } from "../src/proc.ts";
import {
  joinSegments, parseWhisperJson, Transcriber, whisperArgs,
} from "../src/transcribe.ts";
import { makeWav, tmpDir, tone } from "./helpers.ts";

test("joinSegments starts paragraphs after long pauses", () => {
  const segs = [
    { startMs: 0, endMs: 1000, text: " Hallo." },
    { startMs: 1200, endMs: 2500, text: " Hoe gaat het?" },
    { startMs: 3000, endMs: 3100, text: "" },
    { startMs: 6000, endMs: 7000, text: " Nieuw." },
  ];
  assert.equal(joinSegments(segs), "Hallo. Hoe gaat het?\n\nNieuw.");
  assert.equal(joinSegments([]), "");
});

test("parses whisper-cli JSON, tolerating raw control characters", () => {
  const raw = '{"result":{"language":"pl"},"transcription":[{"offsets":{"from":0,"to":1500},"text":" Dzień\tdobry."}]}';
  assert.deepEqual(parseWhisperJson(raw), { language: "pl", segments: [{ startMs: 0, endMs: 1500, text: " Dzień dobry." }] });
  assert.throws(() => parseWhisperJson('{"x":1}'));
});

test("whisper-cli arguments", () => {
  const args = whisperArgs({ modelPath: "/m.bin", wav: "/w.wav", language: "pl", threads: 4, outBase: "/o/t" });
  assert.equal(args[args.indexOf("-l") + 1], "pl");
  assert.equal(args[args.indexOf("-m") + 1], "/m.bin");
  assert.equal(args[args.indexOf("-mc") + 1], "0");
  assert.equal(args[args.indexOf("-of") + 1], "/o/t");
  assert.ok(args.includes("-oj") && args.includes("-np"));
});

interface Call { cmd: string; args: readonly string[]; opts: RunOptions }

/** Fake ffmpeg/whisper-cli: writes the WAV and JSON files a real run would. */
function fakeRunner(wavSamples: ArrayLike<number>, detected = "nl") {
  const calls: Call[] = [];
  const run = async (cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> => {
    calls.push({ cmd, args, opts });
    if (cmd === "ffmpeg") writeFileSync(args.at(-1)!, makeWav(wavSamples));
    if (cmd === "whisper-cli") {
      const base = args[args.indexOf("-of") + 1]!;
      const asked = args[args.indexOf("-l") + 1]!;
      writeFileSync(`${base}.json`, JSON.stringify({
        result: { language: asked === "auto" ? detected : asked },
        transcription: [{ offsets: { from: 0, to: 900 }, text: ` in ${asked}` }],
      }));
    }
    return { code: 0, signal: null, stdout: "", stderr: "" };
  };
  return { calls, run };
}

function transcriber(run: Runner) {
  return new Transcriber({
    ffmpegBin: "ffmpeg", whisperBin: "whisper-cli", modelPath: "/models/m.bin", threads: 3, timeoutMs: 60_000, run,
  });
}

const langArg = (c: Call) => c.args[c.args.indexOf("-l") + 1];

test("transcribe: an allowed detected language needs only one whisper run", async () => {
  const { calls, run } = fakeRunner(tone(3), "pl");
  const t = await transcriber(run).transcribe("/in/input.ogg", tmpDir());
  assert.equal(t.text, "in auto");
  assert.equal(t.language, "pl");
  assert.equal(t.languageName, "Polish");
  assert.equal(t.detectedTop, "pl");
  assert.equal(t.durationSec, 3);
  assert.deepEqual(calls.map((c) => c.cmd), ["ffmpeg", "whisper-cli"]);
  assert.equal(langArg(calls[1]!), "auto");
  assert.equal(calls[1]!.args[calls[1]!.args.indexOf("-t") + 1], "3");
  assert.equal(calls[1]!.opts.timeoutMs, 60_000);
});

test("transcribe: another detected language is transcribed again as English", async () => {
  const { calls, run } = fakeRunner(tone(3), "de");
  const t = await transcriber(run).transcribe("/in/input.ogg", tmpDir());
  assert.equal(t.text, "in en");
  assert.equal(t.language, "en");
  assert.equal(t.detectedTop, "de");
  assert.deepEqual(calls.slice(1).map(langArg), ["auto", "en"]);
});

test("transcribe: silent audio skips Whisper entirely", async () => {
  const { calls, run } = fakeRunner(new Float64Array(16000 * 2));
  const t = await transcriber(run).transcribe("/in/x.ogg", tmpDir());
  assert.equal(t.text, "");
  assert.deepEqual(calls.map((c) => c.cmd), ["ffmpeg"]);
});

test("transcribe: whisper failure becomes a TranscriptionError", async () => {
  const { run: base } = fakeRunner(tone(2));
  const run = async (cmd: string, args: readonly string[], opts: RunOptions) =>
    cmd === "whisper-cli" ? { code: 1, signal: null, stdout: "", stderr: "error: failed to load model" } : base(cmd, args, opts);
  await assert.rejects(transcriber(run).transcribe("/in/x.ogg", tmpDir()), /failed to load model/);
});

test("problems() lists missing binaries and model", () => {
  const p = transcriber(async () => ({ code: 0, signal: null, stdout: "", stderr: "" })).problems();
  assert.equal(p.length, 2);
  assert.ok(p.some((x) => x.includes("download-model")));
});
