// Settings, loaded from the project's .env file and the process environment.
//
// .env is parsed with dotenv's parser only (no dotenv-expand), so values with
// "$", "!" or "*" are taken literally. Environment variables override .env.

import { existsSync, readFileSync, statSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";
import { modelFileName } from "./models.ts";

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_ENV_FILE = path.join(PROJECT_DIR, ".env");

export const KNOWN_KEYS = [
  "TELEGRAM_BOT_TOKEN",
  "ALLOWED_USER_IDS",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "SMTP_FROM",
  "WHISPER_MODEL",
  "WHISPER_MODEL_PATH",
  "WHISPER_BIN",
  "WHISPER_LANGDETECT_BIN",
  "WHISPER_THREADS",
  "WHISPER_TIMEOUT",
  "FFMPEG_BIN",
  "CLAUDE_BIN",
  "CLAUDE_MODEL",
  "CLAUDE_TIMEOUT",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "DATA_DIR",
] as const;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export interface Settings {
  telegramBotToken: string;
  allowedUserIds: ReadonlySet<number>;
  dataDir: string;
  smtpHost: string | undefined;
  smtpPort: number;
  smtpUser: string | undefined;
  smtpPassword: string | undefined;
  smtpFrom: string | undefined;
  whisperModel: string;
  whisperModelPath: string;
  whisperBin: string;
  whisperLangdetectBin: string;
  whisperThreads: number;
  whisperTimeoutSec: number;
  ffmpegBin: string;
  claudeBin: string;
  claudeModel: string;
  claudeTimeoutSec: number;
  claudeOauthToken: string | undefined;
}

export function emailEnabled(s: Settings): boolean {
  return Boolean(s.smtpHost && s.smtpUser && s.smtpPassword);
}

export function emailSender(s: Settings): string | undefined {
  return s.smtpFrom ?? s.smtpUser;
}

/** Values that must never appear in logs. */
export function secretsOf(s: Settings): string[] {
  return [s.telegramBotToken, s.smtpPassword, s.claudeOauthToken].filter(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
}

/** A copy that is safe to print (secrets masked). */
export function describeSettings(s: Settings): Record<string, unknown> {
  return {
    ...s,
    allowedUserIds: [...s.allowedUserIds],
    telegramBotToken: "***",
    smtpPassword: s.smtpPassword ? "***" : undefined,
    claudeOauthToken: s.claudeOauthToken ? "***" : undefined,
  };
}

export function parseUserIds(raw: string): Set<number> {
  const ids = new Set<number>();
  for (const part of raw.trim().split(/[\s,;]+/)) {
    if (!part) continue;
    if (!/^-?\d+$/.test(part)) {
      throw new ConfigError(`ALLOWED_USER_IDS contains a non-numeric entry: ${JSON.stringify(part)}`);
    }
    ids.add(Number(part));
  }
  return ids;
}

function str(values: Record<string, string>, key: string): string | undefined {
  const raw = values[key];
  if (raw === undefined) return undefined;
  const v = raw.trim();
  return v.length > 0 ? v : undefined;
}

function int(values: Record<string, string>, key: string, def: number, min = 0): number {
  const raw = str(values, key);
  if (raw === undefined) return def;
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${key} must be a whole number`);
  const n = Number(raw);
  if (n < min) throw new ConfigError(`${key} must be at least ${min}`);
  return n;
}

function isExecutable(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Find a program on PATH plus extra directories (service environments often have a minimal PATH). */
export function findProgram(name: string, environ: Record<string, string | undefined>, extraDirs: string[] = []): string | undefined {
  const dirs = [...(environ.PATH ?? "").split(path.delimiter), ...extraDirs].filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

export function loadSettings(
  envFile: string | null = DEFAULT_ENV_FILE,
  environ: Record<string, string | undefined> = process.env,
): Settings {
  const values: Record<string, string> = {};
  if (envFile !== null && existsSync(envFile)) {
    Object.assign(values, parseDotenv(readFileSync(envFile)));
  }
  for (const key of KNOWN_KEYS) {
    const v = environ[key];
    if (v !== undefined) values[key] = v;
  }

  const token = str(values, "TELEGRAM_BOT_TOKEN");
  if (!token) throw new ConfigError("TELEGRAM_BOT_TOKEN is not set");
  const rawIds = str(values, "ALLOWED_USER_IDS");
  if (!rawIds) throw new ConfigError("ALLOWED_USER_IDS is not set (comma-separated Telegram user IDs)");
  const allowed = parseUserIds(rawIds);
  if (allowed.size === 0) throw new ConfigError("ALLOWED_USER_IDS is empty");

  const dataDir = path.resolve(str(values, "DATA_DIR") ?? path.join(PROJECT_DIR, "data"));
  const whisperModel = str(values, "WHISPER_MODEL") ?? "large-v3-turbo-q5_0";
  if (!/^[A-Za-z0-9._-]+$/.test(whisperModel)) throw new ConfigError("WHISPER_MODEL contains invalid characters");
  const home = environ.HOME ?? homedir();
  const extraDirs = [path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin"];
  const nativeBin = path.join(PROJECT_DIR, "native", "build", "bin");

  return {
    telegramBotToken: token,
    allowedUserIds: allowed,
    dataDir,
    smtpHost: str(values, "SMTP_HOST"),
    smtpPort: int(values, "SMTP_PORT", 465, 1),
    smtpUser: str(values, "SMTP_USER"),
    // Passwords are used exactly as written (no trimming).
    smtpPassword: values.SMTP_PASSWORD ? values.SMTP_PASSWORD : undefined,
    smtpFrom: str(values, "SMTP_FROM"),
    whisperModel,
    whisperModelPath: path.resolve(
      str(values, "WHISPER_MODEL_PATH") ?? path.join(dataDir, "models", modelFileName(whisperModel)),
    ),
    whisperBin: str(values, "WHISPER_BIN") ?? path.join(nativeBin, "whisper-cli"),
    whisperLangdetectBin: str(values, "WHISPER_LANGDETECT_BIN") ?? path.join(nativeBin, "steno-langdetect"),
    whisperThreads: int(values, "WHISPER_THREADS", Math.min(4, availableParallelism()), 1),
    whisperTimeoutSec: int(values, "WHISPER_TIMEOUT", 3 * 3600, 30),
    ffmpegBin: str(values, "FFMPEG_BIN") ?? findProgram("ffmpeg", environ, extraDirs) ?? "ffmpeg",
    claudeBin: str(values, "CLAUDE_BIN") ?? findProgram("claude", environ, extraDirs) ?? "claude",
    claudeModel: str(values, "CLAUDE_MODEL") ?? "sonnet",
    claudeTimeoutSec: int(values, "CLAUDE_TIMEOUT", 600, 10),
    claudeOauthToken: str(values, "CLAUDE_CODE_OAUTH_TOKEN"),
  };
}
