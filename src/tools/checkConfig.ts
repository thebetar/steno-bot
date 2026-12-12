// Check .env and the local setup without contacting any service:
//   npm run checkconfig

import { ConfigError, emailEnabled, loadSettings } from "../config.ts";
import { Transcriber } from "../transcribe.ts";

function main(): number {
  let s;
  try {
    s = loadSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
      return 1;
    }
    throw err;
  }
  console.log(`OK: ${s.allowedUserIds.size} allowed user(s), email ${emailEnabled(s) ? "on" : "off"}`);
  console.log(`claude: ${s.claudeBin} (model ${s.claudeModel})`);
  console.log(`ffmpeg: ${s.ffmpegBin}`);
  console.log(`whisper: ${s.whisperBin}, model ${s.whisperModelPath}, ${s.whisperThreads} threads`);
  const problems = new Transcriber({
    ffmpegBin: s.ffmpegBin, whisperBin: s.whisperBin, langdetectBin: s.whisperLangdetectBin,
    modelPath: s.whisperModelPath, threads: s.whisperThreads, timeoutMs: 1000,
  }).problems();
  for (const p of problems) console.log(`WARNING: ${p}`);
  return 0;
}

process.exitCode = main();
