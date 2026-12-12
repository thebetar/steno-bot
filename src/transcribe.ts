// Local speech-to-text with whisper.cpp (whisper-cli as a subprocess).
//
// Steps: ffmpeg -> 16 kHz mono WAV; energy check; steno-langdetect prints the
// language probabilities and we pick the best of en/nl/pl; whisper-cli then
// transcribes with that language and writes JSON, which we parse.

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { analyseWav, convertToWav, type Runner } from "./audio.ts";
import { logger } from "./log.ts";
import { runProcess } from "./proc.ts";

const log = logger("transcribe");

export const ALLOWED_LANGUAGES = ["en", "nl", "pl"] as const;
export type Language = (typeof ALLOWED_LANGUAGES)[number];
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", nl: "Dutch", pl: "Polish" };
export const DEFAULT_LANGUAGE: Language = "en";
/** A pause this long between segments starts a new paragraph. */
export const PARAGRAPH_GAP_MS = 2000;

export interface Transcript {
  text: string;
  language: Language;
  languageName: string;
  durationSec: number;
  /** What Whisper itself thought was most likely (may be outside en/nl/pl). */
  detectedTop?: string;
}

export interface Segment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface LangDetection {
  top: string;
  topP: number;
  probs: Record<string, number>;
}

export class TranscriptionError extends Error {
  override name = "TranscriptionError";
}

export function pickLanguage(
  probs: Record<string, number>,
  allowed: readonly Language[] = ALLOWED_LANGUAGES,
  fallback: Language = DEFAULT_LANGUAGE,
): Language {
  let best: Language | undefined;
  let bestP = -Infinity;
  for (const lang of allowed) {
    const p = probs[lang];
    if (typeof p === "number" && Number.isFinite(p) && p > bestP) {
      best = lang;
      bestP = p;
    }
  }
  return best ?? fallback;
}

export function joinSegments(segments: readonly Segment[]): string {
  const paragraphs: string[][] = [];
  let lastEnd: number | undefined;
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    if (paragraphs.length === 0 || (lastEnd !== undefined && seg.startMs - lastEnd >= PARAGRAPH_GAP_MS)) {
      paragraphs.push([]);
    }
    paragraphs[paragraphs.length - 1]!.push(text);
    lastEnd = seg.endMs;
  }
  return paragraphs.map((p) => p.join(" ")).join("\n\n");
}

export function parseLangDetect(stdout: string): LangDetection {
  const data = JSON.parse(stdout.trim()) as Partial<{ top: unknown; top_p: unknown; probs: unknown }>;
  if (typeof data.top !== "string" || typeof data.probs !== "object" || data.probs === null) {
    throw new TranscriptionError("unexpected language detection output");
  }
  const probs: Record<string, number> = {};
  for (const [k, v] of Object.entries(data.probs as Record<string, unknown>)) {
    if (typeof v === "number") probs[k] = v;
  }
  return { top: data.top, topP: typeof data.top_p === "number" ? data.top_p : 0, probs };
}

/** Parse whisper-cli's -oj output. Tolerates raw control characters in text. */
export function parseWhisperJson(raw: string): Segment[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = JSON.parse(raw.replace(/[\u0000-\u001f]/g, " "));
  }
  const items = (data as { transcription?: unknown }).transcription;
  if (!Array.isArray(items)) throw new TranscriptionError("whisper output has no transcription");
  return items.map((item: { offsets?: { from?: unknown; to?: unknown }; text?: unknown }) => ({
    startMs: Number(item.offsets?.from ?? 0),
    endMs: Number(item.offsets?.to ?? 0),
    text: typeof item.text === "string" ? item.text : "",
  }));
}

export interface TranscriberOptions {
  ffmpegBin: string;
  whisperBin: string;
  langdetectBin: string;
  modelPath: string;
  threads: number;
  timeoutMs: number;
  run?: Runner;
}

export function whisperArgs(o: { modelPath: string; wav: string; language: Language; threads: number; outBase: string }): string[] {
  return [
    "-m", o.modelPath,
    "-f", o.wav,
    "-l", o.language,
    "-t", String(o.threads),
    "-bs", "5",
    // No carried-over text context: avoids repetition loops on long recordings.
    "-mc", "0",
    "-sns",
    "-np",
    "-oj", "-of", o.outBase,
  ];
}

export class Transcriber {
  private readonly o: Required<TranscriberOptions>;

  constructor(options: TranscriberOptions) {
    this.o = { run: runProcess, ...options };
  }

  /** Human-readable problems that would stop transcription (missing binaries/model). */
  problems(): string[] {
    const out: string[] = [];
    if (!existsSync(this.o.whisperBin)) out.push(`whisper-cli not found at ${this.o.whisperBin} (run: npm run build-whisper)`);
    if (!existsSync(this.o.langdetectBin)) out.push(`steno-langdetect not found at ${this.o.langdetectBin} (run: npm run build-whisper)`);
    if (!existsSync(this.o.modelPath)) out.push(`Whisper model not found at ${this.o.modelPath} (run: npm run download-model)`);
    return out;
  }

  async detectLanguage(wav: string, offsetMs: number): Promise<LangDetection> {
    const res = await this.o.run(
      this.o.langdetectBin,
      ["-m", this.o.modelPath, "-f", wav, "-t", String(this.o.threads), "-o", String(Math.round(offsetMs)), "-l", ALLOWED_LANGUAGES.join(",")],
      { timeoutMs: Math.min(this.o.timeoutMs, 15 * 60_000) },
    );
    if (res.code !== 0) {
      throw new TranscriptionError(`language detection failed (exit ${res.code ?? res.signal}): ${res.stderr.trim().slice(0, 300)}`);
    }
    return parseLangDetect(res.stdout);
  }

  async transcribe(input: string, workDir: string): Promise<Transcript> {
    const wav = path.join(workDir, "audio.wav");
    await convertToWav(this.o.ffmpegBin, input, wav, 15 * 60_000, this.o.run);
    const info = await analyseWav(wav);
    if (info.durationSec === 0 || !info.hasSignal) {
      return { text: "", language: DEFAULT_LANGUAGE, languageName: LANGUAGE_NAMES[DEFAULT_LANGUAGE], durationSec: info.durationSec };
    }

    const detection = await this.detectLanguage(wav, info.firstSignalMs);
    const language = pickLanguage(detection.probs);

    const outBase = path.join(workDir, "transcript");
    const res = await this.o.run(
      this.o.whisperBin,
      whisperArgs({ modelPath: this.o.modelPath, wav, language, threads: this.o.threads, outBase }),
      { timeoutMs: this.o.timeoutMs, maxOutput: 1024 * 1024 },
    );
    if (res.code !== 0) {
      const detail = res.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
      throw new TranscriptionError(`whisper-cli failed (exit ${res.code ?? res.signal}): ${detail}`);
    }
    const segments = parseWhisperJson(await readFile(`${outBase}.json`, "utf8"));
    const text = joinSegments(segments);
    log.info(`Transcribed ${Math.round(info.durationSec)} s of audio (language ${language}, whisper top ${detection.top})`);
    return { text, language, languageName: LANGUAGE_NAMES[language], durationSec: info.durationSec, detectedTop: detection.top };
  }
}
