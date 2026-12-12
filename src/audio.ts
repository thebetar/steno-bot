// Audio preparation: convert anything to 16 kHz mono 16-bit WAV with ffmpeg,
// and a cheap energy check of the result (no VAD model needed).

import { open } from "node:fs/promises";
import { runProcess, type RunResult, type RunOptions } from "./proc.ts";

export const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 480; // 30 ms
const SIGNAL_RMS = 0.01; // about -40 dBFS
const MIN_SIGNAL_FRAMES = 10; // 0.3 s above the threshold counts as "something there"

export type Runner = (cmd: string, args: readonly string[], opts: RunOptions) => Promise<RunResult>;

export class AudioError extends Error {
  override name = "AudioError";
}

export function ffmpegArgs(input: string, output: string): string[] {
  return [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    // Inputs may only read local files: a crafted playlist cannot fetch URLs.
    "-protocol_whitelist", "file",
    "-i", input,
    "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-ac", "1", "-ar", String(SAMPLE_RATE), "-c:a", "pcm_s16le",
    "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
    "-f", "wav", "-y", output,
  ];
}

export async function convertToWav(
  ffmpegBin: string, input: string, output: string, timeoutMs: number, run: Runner = runProcess,
): Promise<void> {
  const res = await run(ffmpegBin, ffmpegArgs(input, output), { timeoutMs });
  if (res.code !== 0) {
    const detail = res.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
    throw new AudioError(`could not read the audio (ffmpeg exit ${res.code ?? res.signal}): ${detail}`);
  }
}

export interface WavInfo {
  durationSec: number;
  hasSignal: boolean;
  /** Where sound first starts (minus a small margin), for language detection. */
  firstSignalMs: number;
}

interface WavLayout {
  dataOffset: number;
  dataBytes: number;
}

export function parseWavHeader(buf: Buffer, fileSize: number): WavLayout {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new AudioError("not a WAV file");
  }
  let pos = 12;
  let haveFmt = false;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      if (body + 16 > buf.length) break;
      const format = buf.readUInt16LE(body);
      const channels = buf.readUInt16LE(body + 2);
      const rate = buf.readUInt32LE(body + 4);
      const bits = buf.readUInt16LE(body + 14);
      if (format !== 1 || channels !== 1 || rate !== SAMPLE_RATE || bits !== 16) {
        throw new AudioError("expected 16 kHz mono 16-bit PCM");
      }
      haveFmt = true;
    } else if (id === "data") {
      if (!haveFmt) throw new AudioError("WAV data before format");
      const available = Math.max(0, fileSize - body);
      const dataBytes = size === 0 || size === 0xffffffff || size > available ? available : size;
      return { dataOffset: body, dataBytes: dataBytes - (dataBytes % 2) };
    }
    pos = body + size + (size % 2);
  }
  throw new AudioError("WAV has no data chunk");
}

export async function analyseWav(file: string): Promise<WavInfo> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(Math.min(size, 65536));
    await fh.read(head, 0, head.length, 0);
    const { dataOffset, dataBytes } = parseWavHeader(head, size);

    const chunk = Buffer.alloc(1 << 20);
    let pos = 0;
    let frameSum = 0;
    let frameCount = 0;
    let frameIndex = 0;
    let signalFrames = 0;
    let firstSignalFrame = -1;
    while (pos < dataBytes) {
      const want = Math.min(chunk.length, dataBytes - pos);
      const { bytesRead } = await fh.read(chunk, 0, want, dataOffset + pos);
      if (bytesRead <= 0) break;
      const usable = bytesRead - (bytesRead % 2);
      for (let i = 0; i < usable; i += 2) {
        const s = chunk.readInt16LE(i) / 32768;
        frameSum += s * s;
        frameCount++;
        if (frameCount === FRAME_SAMPLES) {
          if (Math.sqrt(frameSum / frameCount) >= SIGNAL_RMS) {
            signalFrames++;
            if (firstSignalFrame < 0) firstSignalFrame = frameIndex;
          }
          frameIndex++;
          frameSum = 0;
          frameCount = 0;
        }
      }
      pos += usable;
      if (usable === 0) break;
    }
    return {
      durationSec: dataBytes / 2 / SAMPLE_RATE,
      hasSignal: signalFrames >= MIN_SIGNAL_FRAMES,
      firstSignalMs: firstSignalFrame < 0 ? 0 : Math.max(0, firstSignalFrame * 30 - 300),
    };
  } finally {
    await fh.close();
  }
}
