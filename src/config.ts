// Settings, loaded from the project's .env file and the process environment.
//
// .env is parsed with dotenv's parser only (no dotenv-expand), so values with
// "$", "!" or "*" are taken literally. Environment variables override .env.

import { existsSync, readFileSync, statSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";
import { modelFileName } from "./models.ts";

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_ENV_FILE = path.join(PROJECT_DIR, ".env");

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
  whisperThreads: number;
  whisperTimeoutSec: number;
  ffmpegBin: string;
  /** Override; undefined means the Claude Code bundled with the Agent SDK. */
  claudeBin: string | undefined;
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

// Every value is a string; a blank one counts as unset.
const blankToUndefined = (v: unknown) => (typeof v === "string" ? v.trim() || undefined : v);
const text = z.preprocess(blankToUndefined, z.string().optional());
const required = (hint = "") => z.preprocess(blankToUndefined, z.string({ error: `is not set${hint}` }));
const int = (min: number) => z.preprocess(
  blankToUndefined,
  z.string().regex(/^\d+$/, "must be a whole number")
    .transform(Number)
    .pipe(z.number().min(min, `must be at least ${min}`))
    .optional(),
);

const userIds = z.string()
  .transform((raw) => raw.split(/[\s,;]+/).filter(Boolean))
  .pipe(z.array(z.string()
    .regex(/^-?\d+$/, { error: (issue) => `contains a non-numeric entry: ${JSON.stringify(issue.input)}` })
    .transform(Number)))
  .transform((ids) => new Set(ids));

const envSchema = z.object({
  TELEGRAM_BOT_TOKEN: required(),
  ALLOWED_USER_IDS: required(" (comma-separated Telegram user IDs)")
    .pipe(userIds.refine((ids) => ids.size > 0, "is empty")),
  SMTP_HOST: text,
  SMTP_PORT: int(1),
  SMTP_USER: text,
  // Passwords are used exactly as written (no trimming).
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: text,
  WHISPER_MODEL: z.preprocess(
    blankToUndefined,
    z.string().regex(/^[A-Za-z0-9._-]+$/, "contains invalid characters").default("large-v3-turbo-q5_0"),
  ),
  WHISPER_MODEL_PATH: text,
  WHISPER_BIN: text,
  WHISPER_THREADS: int(1),
  WHISPER_TIMEOUT: int(30),
  FFMPEG_BIN: text,
  CLAUDE_BIN: text,
  CLAUDE_MODEL: text,
  CLAUDE_TIMEOUT: int(10),
  CLAUDE_CODE_OAUTH_TOKEN: text,
  DATA_DIR: text,
});

function validate<T>(schema: z.ZodType<T>, value: unknown, name?: string): T {
  const res = schema.safeParse(value);
  if (res.success) return res.data;
  const issue = res.error.issues[0]!;
  throw new ConfigError(`${name ?? String(issue.path[0])} ${issue.message}`);
}

export function parseUserIds(raw: string): Set<number> {
  return validate(userIds, raw, "ALLOWED_USER_IDS");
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
  for (const key of Object.keys(envSchema.shape)) {
    const v = environ[key];
    if (v !== undefined) values[key] = v;
  }
  const env = validate(envSchema, values);

  const dataDir = path.resolve(env.DATA_DIR ?? path.join(PROJECT_DIR, "data"));
  const home = environ.HOME ?? homedir();
  const extraDirs = [path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin"];

  return {
    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
    allowedUserIds: env.ALLOWED_USER_IDS,
    dataDir,
    smtpHost: env.SMTP_HOST,
    smtpPort: env.SMTP_PORT ?? 465,
    smtpUser: env.SMTP_USER,
    smtpPassword: env.SMTP_PASSWORD || undefined,
    smtpFrom: env.SMTP_FROM,
    whisperModel: env.WHISPER_MODEL,
    whisperModelPath: path.resolve(
      env.WHISPER_MODEL_PATH ?? path.join(dataDir, "models", modelFileName(env.WHISPER_MODEL)),
    ),
    whisperBin: env.WHISPER_BIN ?? path.join(PROJECT_DIR, "native", "build", "bin", "whisper-cli"),
    whisperThreads: env.WHISPER_THREADS ?? Math.min(4, availableParallelism()),
    whisperTimeoutSec: env.WHISPER_TIMEOUT ?? 3 * 3600,
    ffmpegBin: env.FFMPEG_BIN ?? findProgram("ffmpeg", environ, extraDirs) ?? "ffmpeg",
    claudeBin: env.CLAUDE_BIN,
    claudeModel: env.CLAUDE_MODEL ?? "sonnet",
    claudeTimeoutSec: env.CLAUDE_TIMEOUT ?? 600,
    claudeOauthToken: env.CLAUDE_CODE_OAUTH_TOKEN,
  };
}
