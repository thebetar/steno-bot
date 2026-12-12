import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { atomicWriteJson, ChatStore } from "../src/store.ts";
import { tmpDir } from "./helpers.ts";

test("set, get and persist per chat", () => {
  const file = path.join(tmpDir(), "data", "chats.json");
  const s = new ChatStore(file);
  assert.equal(s.getEmail(1), undefined);
  s.setEmail(1, "a@example.com");
  s.setEmail(-100, "b@example.com");
  assert.equal(new ChatStore(file).getEmail(1), "a@example.com");
  assert.equal(new ChatStore(file).getEmail(-100), "b@example.com");
  s.setEmail(1, undefined);
  assert.equal(new ChatStore(file).getEmail(1), undefined);
  assert.ok(!("1" in JSON.parse(readFileSync(file, "utf8")).chats));
});

test("file is private and no temp file is left", () => {
  const dir = tmpDir();
  const file = path.join(dir, "chats.json");
  new ChatStore(file).setEmail(5, "a@example.com");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ["chats.json"]);
});

test("corrupt file is moved aside", () => {
  const dir = tmpDir();
  const file = path.join(dir, "chats.json");
  writeFileSync(file, "{not json");
  const s = new ChatStore(file);
  assert.equal(s.getEmail(1), undefined);
  assert.ok(readdirSync(dir).some((n) => n.startsWith("chats.json.corrupt-")));
  s.setEmail(1, "a@example.com");
  assert.equal(new ChatStore(file).getEmail(1), "a@example.com");
});

test("a failed write keeps the old file and the in-memory value", () => {
  const dir = tmpDir();
  const file = path.join(dir, "sub", "chats.json");
  const s = new ChatStore(file);
  s.setEmail(1, "old@example.com");
  // Make the target a directory's child of a file so the write fails.
  const broken = new ChatStore(path.join(file, "impossible.json"));
  assert.throws(() => broken.setEmail(1, "new@example.com"));
  assert.equal(broken.getEmail(1), undefined);
  assert.equal(s.getEmail(1), "old@example.com");
});

test("atomicWriteJson creates parent directories", () => {
  const target = path.join(tmpDir(), "a", "b", "x.json");
  atomicWriteJson(target, { k: 1 });
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { k: 1 });
});
