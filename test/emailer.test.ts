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

const POLISH = "Zażółć gęślą jaźń. Łódź, Śląsk, Źródło, Żółw.\n";
const ATT = { filename: "transcript-2026-12-12-0905.txt", data: Buffer.from(POLISH, "utf8") };

test("buildEmail adds the transcript as a UTF-8 text attachment", () => {
  const m = buildEmail("bot@example.org", "a@example.com", "s", "summary", ATT);
  assert.equal(m.attachments?.length, 1);
  assert.equal(m.attachments?.[0]?.filename, ATT.filename);
  assert.equal(m.attachments?.[0]?.contentType, "text/plain; charset=utf-8");
  assert.equal(m.attachments?.[0]?.content.toString("utf8"), POLISH);
});

for (const filename of ["../x.txt", "a b.txt", "x.txt\r\nBcc: e@evil.com", ""]) {
  test(`buildEmail rejects attachment name ${JSON.stringify(filename)}`, () => {
    assert.throws(() => buildEmail("bot@example.org", "a@example.com", "s", "b", { filename, data: Buffer.from("x") }), EmailError);
  });
}

test("real nodemailer MIME (composed in memory, not sent): Polish text survives in the attachment", async () => {
  const nodemailer = (await import("nodemailer")).default;
  let raw = "";
  const factory = () => {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    return { sendMail: async (m: Mail) => { raw = ((await t.sendMail(m)) as { message: Buffer }).message.toString("ascii"); } };
  };
  await sendEmail(settings(), buildEmail("bot@example.org", "a@example.com", "Transcript", "Samenvatting: één", ATT), factory);
  assert.match(raw, /^Subject: Transcript$/m);
  assert.ok(!/[^\x00-\x7f]/.test(raw), "MIME output is 7-bit safe");
  const part = raw.split(/\n--/).find((p) => p.includes(`filename=${ATT.filename}`));
  assert.ok(part, "attachment part present");
  assert.match(part!, /Content-Type: text\/plain; charset=utf-8/i);
  assert.match(part!, /Content-Disposition: attachment/i);
  assert.match(part!, /Content-Transfer-Encoding: base64/i);
  const b64 = part!.split(/\n\n/).slice(1).join("").replace(/\s+/g, "");
  assert.equal(Buffer.from(b64, "base64").toString("utf8"), POLISH);
});
