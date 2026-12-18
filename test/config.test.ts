import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ConfigError, describeSettings, emailEnabled, emailSender, loadSettings, parseUserIds, secretsOf } from "../src/config.ts";
import { tmpDir } from "./helpers.ts";

const BASE = "TELEGRAM_BOT_TOKEN=123:abc\nALLOWED_USER_IDS=111, 222\n";

function envFile(text: string): string {
  const file = path.join(tmpDir(), ".env");
  writeFileSync(file, text);
  return file;
}

test("loads required values and defaults", () => {
  const s = loadSettings(envFile(BASE), {});
  assert.equal(s.telegramBotToken, "123:abc");
  assert.deepEqual([...s.allowedUserIds].sort(), [111, 222]);
  assert.equal(s.whisperModel, "large-v3-turbo-q5_0");
  assert.match(s.whisperModelPath, /data\/models\/ggml-large-v3-turbo-q5_0\.bin$/);
  assert.match(s.whisperBin, /native\/build\/bin\/whisper-cli$/);
  assert.equal(s.claudeModel, "sonnet");
  assert.equal(s.smtpPort, 465);
  assert.equal(emailEnabled(s), false);
});

test("single-quoted password with $ ! * @ is taken literally (no interpolation)", () => {
  const env = BASE + "SMTP_HOST=smtp.example.org\nSMTP_USER=bot@example.org\nSMTP_PASSWORD='pa$HOME!*@x${USER}\\n'\n";
  const s = loadSettings(envFile(env), { HOME: "/h", USER: "u" });
  assert.equal(s.smtpPassword, "pa$HOME!*@x${USER}\\n");
  assert.equal(emailEnabled(s), true);
  assert.equal(emailSender(s), "bot@example.org");
});

test("double-quoted and unquoted values are not interpolated either", () => {
  const s = loadSettings(envFile(BASE + 'SMTP_PASSWORD="a$B"\nSMTP_USER=x$B\n'), { B: "zzz" });
  assert.equal(s.smtpPassword, "a$B");
  assert.equal(s.smtpUser, "x$B");
});

test("secrets are masked in the printable description", () => {
  const s = loadSettings(envFile(BASE + "SMTP_PASSWORD=supersecret\n"), {});
  const text = JSON.stringify(describeSettings(s));
  assert.ok(!text.includes("123:abc") && !text.includes("supersecret"));
  assert.deepEqual(new Set(secretsOf(s)), new Set(["123:abc", "supersecret"]));
});

test("environment overrides the file", () => {
  const s = loadSettings(envFile(BASE), { WHISPER_MODEL: "small", CLAUDE_BIN: "/opt/claude" });
  assert.equal(s.whisperModel, "small");
  assert.match(s.whisperModelPath, /ggml-small\.bin$/);
  assert.equal(s.claudeBin, "/opt/claude");
});

test("missing or invalid values raise ConfigError", () => {
  assert.throws(() => loadSettings(envFile("ALLOWED_USER_IDS=1\n"), {}), ConfigError);
  assert.throws(() => loadSettings(envFile("TELEGRAM_BOT_TOKEN=x\n"), {}), /ALLOWED_USER_IDS/);
  assert.throws(() => loadSettings(envFile(BASE + "SMTP_PORT=abc\n"), {}), ConfigError);
  assert.throws(() => loadSettings(envFile(BASE + "WHISPER_MODEL=../../etc\n"), {}), /invalid/);
  assert.throws(() => parseUserIds("12, bob"), ConfigError);
});

test("finds ffmpeg in ~/.local/bin when PATH is minimal; claude defaults to the SDK's own", () => {
  const home = tmpDir();
  const bin = path.join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "ffmpeg"), "#!/bin/sh\n");
  chmodSync(path.join(bin, "ffmpeg"), 0o755);
  const s = loadSettings(envFile(BASE), { PATH: "/nonexistent", HOME: home });
  assert.equal(s.ffmpegBin, path.join(bin, "ffmpeg"));
  assert.equal(s.claudeBin, undefined);
});

test("blank values count as unset; error messages name the setting", () => {
  const s = loadSettings(envFile(BASE + "SMTP_PORT=\nWHISPER_MODEL='  '\n"), {});
  assert.equal(s.smtpPort, 465);
  assert.equal(s.whisperModel, "large-v3-turbo-q5_0");
  assert.throws(() => loadSettings(envFile(BASE + "CLAUDE_TIMEOUT=5\n"), {}), /^ConfigError: CLAUDE_TIMEOUT must be at least 10$/);
  assert.throws(() => loadSettings(envFile("ALLOWED_USER_IDS=1\n"), {}), /^ConfigError: TELEGRAM_BOT_TOKEN is not set$/);
  assert.throws(() => parseUserIds("12, bob"), /ALLOWED_USER_IDS contains a non-numeric entry: "bob"/);
});
