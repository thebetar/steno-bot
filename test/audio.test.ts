import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { analyseWav, AudioError, convertToWav, ffmpegArgs, parseWavHeader } from "../src/audio.ts";
import { makeWav, tmpDir, tone } from "./helpers.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("ffmpeg arguments: local files only, mono 16 kHz PCM WAV, input passed as one argument", () => {
  const args = ffmpegArgs("/tmp/in put;$(x).ogg", "/tmp/out.wav");
  assert.equal(args[args.indexOf("-i") + 1], "/tmp/in put;$(x).ogg");
  assert.ok(args.indexOf("-protocol_whitelist") < args.indexOf("-i"));
  assert.equal(args[args.indexOf("-protocol_whitelist") + 1], "file");
  assert.equal(args[args.indexOf("-ar") + 1], "16000");
  assert.equal(args[args.indexOf("-ac") + 1], "1");
  assert.equal(args[args.indexOf("-c:a") + 1], "pcm_s16le");
  assert.equal(args.at(-1), "/tmp/out.wav");
});

test("parseWavHeader skips extra chunks and validates the format", () => {
  const wav = makeWav(tone(0.1), true);
  const { dataOffset, dataBytes } = parseWavHeader(wav, wav.length);
  assert.equal(dataBytes, 1600 * 2);
  assert.equal(dataOffset, wav.length - dataBytes);
  const stereo = Buffer.from(wav);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => parseWavHeader(stereo, stereo.length), AudioError);
  assert.throws(() => parseWavHeader(Buffer.from("not a wav file at all"), 21), AudioError);
});

test("analyseWav: silence has no signal, a tone does, and the start is found", async () => {
  const dir = tmpDir();
  const silent = path.join(dir, "s.wav");
  writeFileSync(silent, makeWav(new Float64Array(16000 * 3)));
  const s = await analyseWav(silent);
  assert.equal(s.hasSignal, false);
  assert.equal(s.durationSec, 3);

  const delayed = path.join(dir, "d.wav");
  writeFileSync(delayed, makeWav([...new Float64Array(16000 * 5), ...tone(2)]));
  const d = await analyseWav(delayed);
  assert.equal(d.hasSignal, true);
  assert.equal(d.durationSec, 7);
  assert.ok(d.firstSignalMs >= 4500 && d.firstSignalMs <= 5000, String(d.firstSignalMs));

  const blip = path.join(dir, "b.wav");
  writeFileSync(blip, makeWav([...tone(0.1), ...new Float64Array(16000 * 2)]));
  assert.equal((await analyseWav(blip)).hasSignal, false); // 0.1 s is too short to count
});

test("convertToWav reports ffmpeg failures without throwing raw output", async () => {
  const run = async () => ({ code: 1, signal: null, stdout: "", stderr: "line1\nline2\nInvalid data found when processing input" });
  await assert.rejects(convertToWav("ffmpeg", "in", "out", 1000, run), /Invalid data found/);
});

for (const [name, codec] of [["ogg (voice note)", ["-c:a", "libopus"]], ["mp4 (video note)", ["-c:a", "aac"]], ["mp3", []]] as const) {
  test(`real ffmpeg converts ${name} to analysable WAV`, { skip: !hasFfmpeg && "needs ffmpeg" }, async () => {
    const dir = tmpDir();
    const ext = name.split(" ")[0];
    const input = path.join(dir, `in.${ext}`);
    const r = spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=44100", "-ac", "2", ...codec, input]);
    assert.equal(r.status, 0, String(r.stderr));
    const out = path.join(dir, "out.wav");
    await convertToWav("ffmpeg", input, out, 30_000);
    const info = await analyseWav(out);
    assert.ok(Math.abs(info.durationSec - 2) < 0.1, String(info.durationSec));
    assert.equal(info.hasSignal, true);
  });
}

test("real ffmpeg rejects a garbage file", { skip: !hasFfmpeg && "needs ffmpeg" }, async () => {
  const dir = tmpDir();
  const input = path.join(dir, "x.ogg");
  writeFileSync(input, "this is not audio".repeat(10));
  await assert.rejects(convertToWav("ffmpeg", input, path.join(dir, "o.wav"), 30_000), AudioError);
});
