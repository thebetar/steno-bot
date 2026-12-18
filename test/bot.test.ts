import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GrammyError, HttpError } from "grammy";
import type { Update } from "grammy/types";
import { createApp, safeSuffix, TELEGRAM_DOWNLOAD_LIMIT, TelegramIO, tooBigText, withRetries } from "../src/bot.ts";
import type { Settings } from "../src/config.ts";
import { FileTooBig, type Job } from "../src/jobs.ts";
import { tmpDir } from "./helpers.ts";

const ALLOWED = 111;
const STRANGER = 999;
const TOKEN = "123456:TEST-TOKEN-NOT-REAL";

function settings(over: Partial<Settings> = {}): Settings {
  return {
    telegramBotToken: TOKEN, allowedUserIds: new Set([ALLOWED]), dataDir: path.join(tmpDir(), "data"),
    smtpHost: "smtp.example.org", smtpPort: 465, smtpUser: "bot@example.org", smtpPassword: "pw", smtpFrom: undefined,
    whisperModel: "m", whisperModelPath: "/m", whisperBin: "w", whisperLangdetectBin: "l", whisperThreads: 1, whisperTimeoutSec: 60,
    ffmpegBin: "ffmpeg", claudeBin: "claude", claudeModel: "sonnet", claudeTimeoutSec: 60, claudeOauthToken: undefined,
    ...over,
  };
}

const botInfo = {
  id: 42, is_bot: true as const, first_name: "steno", username: "steno_test_bot",
  can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
  supports_guest_queries: false, needs_inline_query_location: false,
  can_connect_to_business: false, has_main_web_app: false, has_topics_enabled: false, allows_users_to_create_topics: false,
} as never;

interface ApiCall { method: string; payload: Record<string, unknown> }

/** App with every Bot API call answered locally (nothing reaches Telegram). */
function makeApp(over: Partial<Settings> = {}) {
  const transcriber = { transcribe: async () => { throw new Error("not used"); }, problems: () => [] };
  const app = createApp(settings(over), { botInfo, transcriber });
  const calls: ApiCall[] = [];
  app.bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    const p = payload as { chat_id?: number; text?: string };
    const result = method === "sendMessage"
      ? { message_id: calls.length, date: 0, chat: { id: p.chat_id, type: "private" }, text: p.text }
      : true;
    return { ok: true, result } as never;
  });
  const submitted: Job[] = [];
  app.runner.submit = async (job: Job) => { submitted.push(job); };
  const replies = () => calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload.text));
  return { app, calls, submitted, replies };
}

let updateId = 1;
function update(userId: number, fields: Record<string, unknown>, chatType = "private"): Update {
  const text = fields.text as string | undefined;
  return {
    update_id: updateId++,
    message: {
      message_id: 5, date: Math.floor(Date.now() / 1000),
      chat: { id: chatType === "private" ? userId : -100, type: chatType },
      from: { id: userId, is_bot: false, first_name: "X" },
      ...(text?.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}),
      ...fields,
    },
  } as never;
}

const VOICE = { voice: { file_id: "VOICE1", file_unique_id: "u1", duration: 3, file_size: 1000 } };

test("a stranger is refused with their ID; nothing is queued or stored", async () => {
  const { app, calls, submitted, replies } = makeApp();
  for (const u of [update(STRANGER, VOICE), update(STRANGER, { text: "/help" }), update(STRANGER, { text: "/email a@example.com" })]) {
    await app.bot.handleUpdate(u);
  }
  assert.deepEqual(submitted, []);
  assert.equal(replies().length, 3);
  assert.ok(replies().every((t) => t.includes(String(STRANGER)) && t.includes("private")));
  assert.ok(!calls.some((c) => c.method === "getFile"));
  assert.equal(app.store.getEmail(STRANGER), undefined);
});

test("a stranger in a group is ignored silently", async () => {
  const { app, calls, submitted } = makeApp();
  await app.bot.handleUpdate(update(STRANGER, VOICE, "group"));
  assert.deepEqual(calls, []);
  assert.deepEqual(submitted, []);
});

test("updates without a user (channel posts) are dropped", async () => {
  const { app, calls } = makeApp();
  await app.bot.handleUpdate({ update_id: 99, channel_post: { message_id: 1, date: 0, chat: { id: -5, type: "channel", title: "c" }, text: "hi" } } as never);
  assert.deepEqual(calls, []);
});

test("an allowed voice message is queued", async () => {
  const { app, submitted } = makeApp();
  await app.bot.handleUpdate(update(ALLOWED, VOICE));
  assert.equal(submitted.length, 1);
  assert.deepEqual([submitted[0]!.chatId, submitted[0]!.fileId, submitted[0]!.suffix], [ALLOWED, "VOICE1", ".ogg"]);
});

test("audio documents and video notes are accepted; unsafe names only give an extension", async () => {
  const { app, submitted } = makeApp();
  await app.bot.handleUpdate(update(ALLOWED, { document: { file_id: "D1", file_unique_id: "d", file_name: "../../etc/x.M4A", mime_type: "audio/mp4", file_size: 10 } }));
  await app.bot.handleUpdate(update(ALLOWED, { video_note: { file_id: "V1", file_unique_id: "v", length: 240, duration: 2 } }));
  assert.deepEqual(submitted.map((j) => [j.fileId, j.suffix]), [["D1", ".m4a"], ["V1", ".mp4"]]);
});

test("a non-audio document is not queued", async () => {
  const { app, submitted, replies } = makeApp();
  await app.bot.handleUpdate(update(ALLOWED, { document: { file_id: "D1", file_unique_id: "d", file_name: "x.pdf", mime_type: "application/pdf" } }));
  assert.deepEqual(submitted, []);
  assert.match(replies().at(-1)!, /voice message/);
});

test("a too-big file is refused before any download", async () => {
  const { app, calls, submitted, replies } = makeApp();
  await app.bot.handleUpdate(update(ALLOWED, { audio: { file_id: "A1", file_unique_id: "a", duration: 3000, file_size: TELEGRAM_DOWNLOAD_LIMIT + 1 } }));
  assert.deepEqual(submitted, []);
  assert.ok(!calls.some((c) => c.method === "getFile"));
  assert.ok(replies().at(-1)!.includes("20 MB") && replies().at(-1)!.includes("20.0 MB"));
});

test("/start and /help", async () => {
  const { app, replies } = makeApp();
  await app.bot.handleUpdate(update(ALLOWED, { text: "/start" }));
  await app.bot.handleUpdate(update(ALLOWED, { text: "/help" }));
  assert.equal(replies().length, 2);
  assert.ok(replies()[0]!.includes("/email"));
  assert.ok(replies()[0]!.includes(".txt file"));
});

test("/email flow: show, set, reject invalid, off", async () => {
  const { app, replies } = makeApp();
  const send = (text: string) => app.bot.handleUpdate(update(ALLOWED, { text }));
  await send("/email");
  assert.match(replies().at(-1)!, /No email address set/);
  await send("/email Me@Example.com");
  assert.equal(app.store.getEmail(ALLOWED), "Me@example.com");
  await send("/email");
  assert.ok(replies().at(-1)!.includes("Me@example.com"));
  await send("/email not-an-address");
  assert.match(replies().at(-1)!, /valid/);
  await send("/email a@example.com b@example.com");
  await send("/email x@example.com\nBcc: y@evil.com");
  assert.equal(app.store.getEmail(ALLOWED), "Me@example.com");
  await send("/email off");
  assert.equal(app.store.getEmail(ALLOWED), undefined);
});

test("/email when SMTP is not configured", async () => {
  const { app, replies } = makeApp({ smtpPassword: undefined });
  await app.bot.handleUpdate(update(ALLOWED, { text: "/email a@example.com" }));
  assert.match(replies().at(-1)!, /not configured/);
  assert.equal(app.store.getEmail(ALLOWED), undefined);
});

test("safeSuffix and tooBigText", () => {
  assert.equal(safeSuffix("rec.MP3", ".audio"), ".mp3");
  assert.equal(safeSuffix("x/../../evil", ".audio"), ".audio");
  assert.equal(safeSuffix("weird.ext;rm", ".audio"), ".audio");
  assert.equal(safeSuffix(undefined, ".ogg"), ".ogg");
  assert.ok(tooBigText(25 * 1024 * 1024).includes("25.0 MB"));
});

const apiError = (code: number, description: string, retry?: number) =>
  new GrammyError("x", { ok: false, error_code: code, description, ...(retry ? { parameters: { retry_after: retry } } : {}) }, "sendMessage", {});

test("withRetries: retries 429 and network errors, not other API errors", async () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  let n = 0;
  const flaky = async () => {
    n++;
    if (n === 1) throw new HttpError("net", new Error("ECONNRESET"));
    if (n === 2) throw apiError(429, "Too Many Requests", 3);
    return "ok";
  };
  assert.equal(await withRetries(flaky, 4, sleep), "ok");
  assert.deepEqual(sleeps, [2000, 3000]);
  n = 0;
  await assert.rejects(withRetries(async () => { n++; throw apiError(400, "Bad Request: message is not modified"); }, 4, sleep), GrammyError);
  assert.equal(n, 1);
  await assert.rejects(withRetries(async () => { throw new HttpError("net", new Error("x")); }, 3, sleep), HttpError);
});

test("download: 'file is too big' from getFile becomes FileTooBig", async () => {
  const { app } = makeApp();
  app.bot.api.config.use(async () => ({ ok: false, error_code: 400, description: "Bad Request: file is too big" }) as never);
  const io = new TelegramIO(app.bot.api, TOKEN);
  await assert.rejects(io.download("F", "/nonexistent/x"), FileTooBig);
});

test("download streams the file; errors never contain the token", async () => {
  const { app } = makeApp();
  app.bot.api.config.use(async () => ({ ok: true, result: { file_id: "F", file_unique_id: "u", file_path: "voice/file_1.oga" } }) as never);
  const urls: string[] = [];
  const okFetch = (async (url: string) => { urls.push(url); return new Response("OPUSDATA"); }) as unknown as typeof fetch;
  const dest = path.join(tmpDir(), "in.ogg");
  await new TelegramIO(app.bot.api, TOKEN, okFetch).download("F", dest);
  assert.equal(readFileSync(dest, "utf8"), "OPUSDATA");
  assert.equal(urls[0], `https://api.telegram.org/file/bot${TOKEN}/voice/file_1.oga`);

  const failFetch = (async () => { throw new TypeError(`fetch failed for https://api.telegram.org/file/bot${TOKEN}/x`); }) as unknown as typeof fetch;
  const err = await new TelegramIO(app.bot.api, TOKEN, failFetch).download("F", dest + "2").catch((e: unknown) => e as Error);
  assert.ok(err instanceof Error && !err.message.includes(TOKEN));
  const notFound = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
  const err2 = (await new TelegramIO(app.bot.api, TOKEN, notFound).download("F", dest + "3").catch((e: unknown) => e)) as Error;
  assert.match(err2.message, /HTTP 404/);
  assert.equal(existsSync(dest + "3"), false);
});
