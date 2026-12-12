import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEmailBody, buildReply, formatDuration, splitText, TRANSCRIPT_FILENAME } from "../src/formatting.ts";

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

test("short transcript goes inline", () => {
  const r = buildReply("Kort.", "Hallo wereld.", "Dutch");
  assert.deepEqual(r.messages, ["Summary (Dutch):\n\nKort.", "Transcript:\n\nHallo wereld."]);
  assert.equal(r.attachment, undefined);
});

test("long transcript is attached as transcript.txt", () => {
  const transcript = "Ä".repeat(5000);
  const r = buildReply("Sum.", transcript, "English", undefined, 4000);
  assert.equal(r.messages.length, 1);
  assert.equal(r.attachment?.filename, TRANSCRIPT_FILENAME);
  assert.equal(r.attachment?.data.toString("utf8").trim(), transcript);
});

test("long summary is split; missing summary still sends the transcript", () => {
  const r = buildReply("word ".repeat(2000), "t", "English", undefined, 4000);
  assert.ok(r.messages.length >= 3 && r.messages.every((m) => m.length <= 4000));
  const r2 = buildReply(undefined, "Hallo", "Dutch", "claude timed out after 600 s");
  assert.ok(r2.messages[0]!.includes("timed out"));
  assert.equal(r2.messages[1], "Transcript:\n\nHallo");
});

test("email body has summary and transcript", () => {
  const body = buildEmailBody("De samenvatting", "Het transcript", "Dutch", 125);
  assert.ok(body.includes("De samenvatting") && body.includes("Het transcript") && body.includes("2 min 5 s"));
  assert.ok(buildEmailBody(undefined, "t", "Dutch", 1).includes("unavailable"));
});

test("formatDuration", () => {
  assert.equal(formatDuration(5), "5 s");
  assert.equal(formatDuration(65), "1 min 5 s");
  assert.equal(formatDuration(3700), "1 h 1 min");
});
