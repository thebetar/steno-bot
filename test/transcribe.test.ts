import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import type { Runner } from "../src/audio.ts";
import type { RunOptions, RunResult } from "../src/proc.ts";
import {
  joinSegments, parseLangDetect, parseWhisperJson, pickLanguage, Transcriber, whisperArgs,
} from "../src/transcribe.ts";
import { makeWav, tmpDir, tone } from "./helpers.ts";

test("pickLanguage restricts to en/nl/pl", () => {
  assert.equal(pickLanguage({ de: 0.7, nl: 0.2, en: 0.05, pl: 0.01 }), "nl");
  assert.equal(pickLanguage({ pl: 0.4, en: 0.5 }), "en");
  assert.equal(pickLanguage({ fr: 0.9 }), "en");
  assert.equal(pickLanguage({}), "en");
});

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
  assert.deepEqual(parseWhisperJson(raw), [{ startMs: 0, endMs: 1500, text: " Dzień dobry." }]);
  assert.throws(() => parseWhisperJson('{"x":1}'));
});

test("parses steno-langdetect output", () => {
  const d = parseLangDetect('{"top":"de","top_p":0.6,"probs":{"en":0.05,"nl":0.3,"pl":0.01}}\n');
  assert.equal(d.top, "de");
  assert.equal(pickLanguage(d.probs), "nl");
  assert.throws(() => parseLangDetect('{"probs":{}}'));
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

/** Fake ffmpeg/langdetect/whisper-cli: writes the WAV and JSON files a real run would. */
function fakeRunner(wavSamples: ArrayLike<number>, probs: Record<string, number>, top = "de") {
  const calls: Call[] = [];
  const run = async (cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> => {
    calls.push({ cmd, args, opts });
    if (cmd === "ffmpeg") writeFileSync(args.at(-1)!, makeWav(wavSamples));
    if (cmd === "langdetect") return { code: 0, signal: null, stdout: JSON.stringify({ top, top_p: 0.6, probs }), stderr: "" };
    if (cmd === "whisper-cli") {
      const base = args[args.indexOf("-of") + 1]!;
      writeFileSync(`${base}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 900 }, text: " Dzień dobry." }] }));
    }
    return { code: 0, signal: null, stdout: "", stderr: "" };
  };
  return { calls, run };
}

function transcriber(run: Runner) {
  return new Transcriber({
    ffmpegBin: "ffmpeg", whisperBin: "whisper-cli", langdetectBin: "langdetect",
    modelPath: "/models/m.bin", threads: 3, timeoutMs: 60_000, run,
  });
}

test("transcribe: converts, detects language at first sound, restricts it, runs whisper with it", async () => {
  const { calls, run } = fakeRunner([...new Float64Array(16000 * 4), ...tone(3)], { en: 0.05, nl: 0.1, pl: 0.3 });
  const t = await transcriber(run).transcribe("/in/input.ogg", tmpDir());
  assert.equal(t.text, "Dzień dobry.");
  assert.equal(t.language, "pl");
  assert.equal(t.languageName, "Polish");
  assert.equal(t.detectedTop, "de");
  assert.equal(t.durationSec, 7);
  assert.deepEqual(calls.map((c) => c.cmd), ["ffmpeg", "langdetect", "whisper-cli"]);
  const ld = calls[1]!.args;
  const offset = Number(ld[ld.indexOf("-o") + 1]);
  assert.ok(offset >= 3500 && offset <= 4000, String(offset));
  assert.equal(ld[ld.indexOf("-l") + 1], "en,nl,pl");
  const wa = calls[2]!.args;
  assert.equal(wa[wa.indexOf("-l") + 1], "pl");
  assert.equal(wa[wa.indexOf("-t") + 1], "3");
  assert.equal(calls[2]!.opts.timeoutMs, 60_000);
});

test("transcribe: silent audio skips Whisper entirely", async () => {
  const { calls, run } = fakeRunner(new Float64Array(16000 * 2), {});
  const t = await transcriber(run).transcribe("/in/x.ogg", tmpDir());
  assert.equal(t.text, "");
  assert.deepEqual(calls.map((c) => c.cmd), ["ffmpeg"]);
});

test("transcribe: whisper failure becomes a TranscriptionError", async () => {
  const { run: base } = fakeRunner(tone(2), { nl: 0.9 });
  const run = async (cmd: string, args: readonly string[], opts: RunOptions) =>
    cmd === "whisper-cli" ? { code: 1, signal: null, stdout: "", stderr: "error: failed to load model" } : base(cmd, args, opts);
  await assert.rejects(transcriber(run).transcribe("/in/x.ogg", tmpDir()), /failed to load model/);
});

test("problems() lists missing binaries and model", () => {
  const p = transcriber(async () => ({ code: 0, signal: null, stdout: "", stderr: "" })).problems();
  assert.equal(p.length, 3);
  assert.ok(p.some((x) => x.includes("download-model")));
});
