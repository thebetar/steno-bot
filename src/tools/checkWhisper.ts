// Transcribe one local file with the bot's own transcription code:
//   npm run checkwhisper -- path/to/audio.ogg
// Prints the detected language, timing and the transcript. Nothing is sent anywhere.

import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ConfigError, loadSettings } from "../config.ts";
import { Transcriber } from "../transcribe.ts";

async function main(argv: string[]): Promise<number> {
  if (argv.length !== 1) {
    console.error("Usage: npm run checkwhisper -- path/to/audio-file");
    return 2;
  }
  let settings;
  try {
    settings = loadSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
      return 1;
    }
    throw err;
  }
  const transcriber = new Transcriber({
    ffmpegBin: settings.ffmpegBin,
    whisperBin: settings.whisperBin,
    langdetectBin: settings.whisperLangdetectBin,
    modelPath: settings.whisperModelPath,
    threads: settings.whisperThreads,
    timeoutMs: settings.whisperTimeoutSec * 1000,
  });
  const problems = transcriber.problems();
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    return 1;
  }
  const tmpRoot = path.join(settings.dataDir, "tmp");
  mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(path.join(tmpRoot, "check-"));
  console.log(`Model: ${settings.whisperModelPath} (threads: ${settings.whisperThreads})`);
  const start = performance.now();
  try {
    const t = await transcriber.transcribe(path.resolve(argv[0]!), work);
    const secs = (performance.now() - start) / 1000;
    console.log(`Language: ${t.language} (${t.languageName}); Whisper's own top guess: ${t.detectedTop ?? "-"}`);
    console.log(`Audio: ${t.durationSec.toFixed(1)} s; processing took ${secs.toFixed(1)} s`);
    console.log(`Transcript:\n${t.text || "(no speech found)"}`);
    return 0;
  } catch (err) {
    console.error(`Failed: ${(err as Error).message}`);
    return 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv.slice(2));
