import assert from "node:assert/strict";
import { test } from "node:test";
import type { Settings } from "../src/config.ts";
import { buildEmail, defaultSubject, EmailError, sendEmail, transportOptions, type Mail } from "../src/emailer.ts";

function settings(over: Partial<Settings> = {}): Settings {
  return {
    telegramBotToken: "t", allowedUserIds: new Set([1]), dataDir: "/tmp/x",
    smtpHost: "smtp.example.org", smtpPort: 465, smtpUser: "bot@example.org", smtpPassword: "p$w!", smtpFrom: undefined,
    whisperModel: "m", whisperModelPath: "/m", whisperBin: "w", whisperLangdetectBin: "l", whisperThreads: 1, whisperTimeoutSec: 60,
    ffmpegBin: "ffmpeg", claudeBin: "claude", claudeModel: "sonnet", claudeTimeoutSec: 60, claudeOauthToken: undefined,
    ...over,
  };
}

test("buildEmail normalises addresses and keeps the UTF-8 body", () => {
  const m = buildEmail("bot@example.org", "Me@Example.NL", "Transcript 2026-01-01 10:00", "Zażółć gęślą jaźń");
  assert.equal(m.to, "Me@example.nl");
  assert.equal(m.from, "bot@example.org");
  assert.equal(m.text, "Zażółć gęślą jaźń");
});

for (const to of ["a@example.com\r\nBcc: x@evil.com", "a@example.com, b@example.com", "bad"]) {
  test(`buildEmail rejects recipient ${JSON.stringify(to)}`, () => {
    assert.throws(() => buildEmail("bot@example.org", to, "s", "b"), EmailError);
  });
}

test("buildEmail rejects a subject with a newline", () => {
  assert.throws(() => buildEmail("bot@example.org", "a@example.com", "s\r\nBcc: x@evil.com", "b"), EmailError);
});

test("transport: implicit TLS on 465 with certificate checks", () => {
  const o = transportOptions(settings());
  assert.equal(o.secure, true);
  assert.equal(o.port, 465);
  assert.equal((o.tls as { rejectUnauthorized: boolean }).rejectUnauthorized, true);
  assert.deepEqual(o.auth, { user: "bot@example.org", pass: "p$w!" });
});

test("sendEmail uses the transport and closes it", async () => {
  const sent: Mail[] = [];
  let closed = false;
  const mail = buildEmail("bot@example.org", "a@example.com", "s", "b");
  await sendEmail(settings(), mail, () => ({ sendMail: async (m: Mail) => sent.push(m), close: () => (closed = true) }));
  assert.deepEqual(sent, [mail]);
  assert.equal(closed, true);
});

test("errors are mapped without leaking the password", async () => {
  const mail = buildEmail("bot@example.org", "a@example.com", "s", "b");
  const failWith = (e: object) => () => ({ sendMail: async () => { throw Object.assign(new Error("Invalid login: 535 p$w!"), e); } });
  const err = await sendEmail(settings(), mail, failWith({ code: "EAUTH" })).catch((e: unknown) => e as Error);
  assert.ok(err instanceof EmailError && /login failed/.test(err.message) && !err.message.includes("p$w!"));
  await assert.rejects(sendEmail(settings(), mail, failWith({ code: "ECONNECTION" })), /ECONNECTION/);
  await assert.rejects(sendEmail(settings({ smtpPassword: undefined }), mail, failWith({})), /not configured/);
});

test("default subject is a single line", () => {
  const s = defaultSubject();
  assert.ok(s.startsWith("Transcript ") && !s.includes("\n"));
});
