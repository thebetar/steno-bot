import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEmailBody, buildReply, formatDuration, splitText, transcriptFilename } from "../src/formatting.ts";

const WHEN = new Date(2026, 11, 12, 9, 5); // 12 Dec 2026, 09:05 local time

test("short text is unchanged", () => {
  assert.deepEqual(splitText("hello", 100), ["hello"]);
  assert.deepEqual(splitText("", 100), []);
});

test("split prefers paragraphs, then sentences", () => {
  assert.deepEqual(splitText("a".repeat(60) + "\n\n" + "b".repeat(60), 100), ["a".repeat(60), "b".repeat(60)]);
  const text = "Zdanie pierwsze jest tutaj. ".repeat(10).trim();
  const chunks = splitText(text, 100);
  assert.ok(chunks.every((c) => c.length <= 100 && c.endsWith(".")));
  assert.equal(chunks.join(" "), text);
});

test("hard cut when there are no spaces", () => {
  assert.deepEqual(splitText("x".repeat(250), 100), ["x".repeat(100), "x".repeat(100), "x".repeat(50)]);
});

test("long text respects the limit and loses nothing", () => {
  const words = Array.from({ length: 5000 }, (_, i) => `woord${i}`).join(" ");
  const chunks = splitText(words, 4000);
  assert.ok(chunks.every((c) => c.length <= 4000));
  assert.equal(chunks.join(" "), words);
});

test("file name is transcript-YYYY-MM-DD-HHMM.txt", () => {
  assert.equal(transcriptFilename(WHEN), "transcript-2026-12-12-0905.txt");
});

test("summary is a message; even a short transcript is always an attachment", () => {
  const r = buildReply("Kort.", "Hallo wereld.", "Dutch", WHEN);
  assert.deepEqual(r.messages, ["Summary (Dutch):\n\nKort."]);
  assert.equal(r.attachment.filename, "transcript-2026-12-12-0905.txt");
  assert.equal(r.attachment.data.toString("utf8"), "Hallo wereld.\n");
});

test("transcript file is UTF-8 and keeps Polish characters", () => {
  const text = "Zażółć gęślą jaźń. Ąę Łł Śś Źź Żż.";
  const r = buildReply("Sum.", text, "Polish", WHEN);
  assert.equal(r.attachment.data.toString("utf8").trim(), text);
  assert.ok(r.attachment.data.length > text.length); // multi-byte characters really encoded
});

test("long summary is split within the limit", () => {
  const r = buildReply("word ".repeat(2000), "t", "English", WHEN, undefined, 4000);
  assert.ok(r.messages.length >= 3 && r.messages.every((m) => m.length <= 4000));
});

test("failed summary: the message says so and the transcript is still attached", () => {
  const r = buildReply(undefined, "Hallo", "Dutch", WHEN, "claude timed out after 600 s");
  assert.equal(r.messages.length, 1);
  assert.match(r.messages[0]!, /Summary unavailable: claude timed out after 600 s/);
  assert.match(r.messages[0]!, /attached/);
  assert.equal(r.attachment.data.toString("utf8"), "Hallo\n");
});

test("email body has the summary, names the attachment, never contains the transcript", () => {
  const body = buildEmailBody("De samenvatting", "Dutch", 125, "transcript-2026-12-12-0905.txt");
  assert.ok(body.includes("De samenvatting") && body.includes("2 min 5 s"));
  assert.ok(body.includes("attached as transcript-2026-12-12-0905.txt"));
  const failed = buildEmailBody(undefined, "Dutch", 1, "t.txt", "claude timed out after 600 s");
  assert.match(failed, /Summary unavailable: claude timed out/);
});

test("formatDuration", () => {
  assert.equal(formatDuration(5), "5 s");
  assert.equal(formatDuration(65), "1 min 5 s");
  assert.equal(formatDuration(3700), "1 h 1 min");
});
