// Local speech-to-text with whisper.cpp (whisper-cli as a subprocess).
//
// Steps: ffmpeg -> 16 kHz mono WAV; energy check; whisper-cli detects the language
// and transcribes, writing JSON which we parse. If it detected something other than
// en/nl/pl, we transcribe once more as English.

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
  /** What Whisper detected (may be outside en/nl/pl). */
  detectedTop?: string;
}

export interface Segment {
  startMs: number;
  endMs: number;
  text: string;
}

export class TranscriptionError extends Error {
  override name = "TranscriptionError";
}

function isAllowed(language: string | undefined): language is Language {
  return (ALLOWED_LANGUAGES as readonly string[]).includes(language ?? "");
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

/** Parse whisper-cli's -oj output. Tolerates raw control characters in text. */
export function parseWhisperJson(raw: string): { language: string | undefined; segments: Segment[] } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = JSON.parse(raw.replace(/[\u0000-\u001f]/g, " "));
  }
  const { transcription: items, result } = data as { transcription?: unknown; result?: { language?: unknown } };
  if (!Array.isArray(items)) throw new TranscriptionError("whisper output has no transcription");
  const segments = items.map((item: { offsets?: { from?: unknown; to?: unknown }; text?: unknown }) => ({
    startMs: Number(item.offsets?.from ?? 0),
    endMs: Number(item.offsets?.to ?? 0),
    text: typeof item.text === "string" ? item.text : "",
  }));
  return { language: typeof result?.language === "string" ? result.language : undefined, segments };
}

export interface TranscriberOptions {
  ffmpegBin: string;
  whisperBin: string;
  modelPath: string;
  threads: number;
  timeoutMs: number;
  run?: Runner;
}

export function whisperArgs(o: { modelPath: string; wav: string; language: Language | "auto"; threads: number; outBase: string }): string[] {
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
    if (!existsSync(this.o.modelPath)) out.push(`Whisper model not found at ${this.o.modelPath} (run: npm run download-model)`);
    return out;
  }

  private async whisper(wav: string, language: Language | "auto", workDir: string) {
    const outBase = path.join(workDir, "transcript");
    const res = await this.o.run(
      this.o.whisperBin,
      whisperArgs({ modelPath: this.o.modelPath, wav, language, threads: this.o.threads, outBase }),
      { timeoutMs: this.o.timeoutMs },
    );
    if (res.code !== 0) {
      const detail = res.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
      throw new TranscriptionError(`whisper-cli failed (exit ${res.code ?? res.signal}): ${detail}`);
    }
    return parseWhisperJson(await readFile(`${outBase}.json`, "utf8"));
  }

  async transcribe(input: string, workDir: string): Promise<Transcript> {
    const wav = path.join(workDir, "audio.wav");
    await convertToWav(this.o.ffmpegBin, input, wav, 15 * 60_000, this.o.run);
    const info = await analyseWav(wav);
    if (info.durationSec === 0 || !info.hasSignal) {
      return { text: "", language: DEFAULT_LANGUAGE, languageName: LANGUAGE_NAMES[DEFAULT_LANGUAGE], durationSec: info.durationSec };
    }

    let result = await this.whisper(wav, "auto", workDir);
    const detected = result.language;
    const language = isAllowed(detected) ? detected : DEFAULT_LANGUAGE;
    if (!isAllowed(detected)) result = await this.whisper(wav, language, workDir);

    const text = joinSegments(result.segments);
    log.info(`Transcribed ${Math.round(info.durationSec)} s of audio (language ${language}, whisper detected ${detected ?? "?"})`);
    return {
      text, language, languageName: LANGUAGE_NAMES[language], durationSec: info.durationSec,
      ...(detected ? { detectedTop: detected } : {}),
    };
  }
}
