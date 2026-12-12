// Per-chat settings, persisted as JSON with atomic writes.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, chmodSync, existsSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { logger } from "./log.ts";

const log = logger("store");

interface StoreData {
  version: number;
  chats: Record<string, { email?: string }>;
}

/** Write JSON so readers see either the old or the new file, never a partial one. */
export function atomicWriteJson(file: string, data: unknown): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeSync(fd, JSON.stringify(data, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // already gone
    }
    throw err;
  }
  try {
    const dfd = openSync(dir, "r");
    try {
      fsyncSync(dfd);
    } finally {
      closeSync(dfd);
    }
  } catch {
    // directory fsync is best effort
  }
}

export class ChatStore {
  private data: StoreData;
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    this.data = this.load();
  }

  private load(): StoreData {
    if (!existsSync(this.file)) return { version: 1, chats: {} };
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (
        typeof parsed !== "object" || parsed === null ||
        typeof (parsed as StoreData).chats !== "object" || (parsed as StoreData).chats === null
      ) {
        throw new Error("unexpected structure");
      }
      return parsed as StoreData;
    } catch (err) {
      const backup = `${this.file}.corrupt-${Math.floor(Date.now() / 1000)}`;
      log.warn(`Chat store unreadable (${(err as Error).message}); moving it to ${path.basename(backup)}`);
      try {
        renameSync(this.file, backup);
      } catch {
        // ignore
      }
      return { version: 1, chats: {} };
    }
  }

  getEmail(chatId: number): string | undefined {
    return this.data.chats[String(chatId)]?.email;
  }

  setEmail(chatId: number, email: string | undefined): void {
    const chats = { ...this.data.chats };
    const entry = { ...(chats[String(chatId)] ?? {}) };
    if (email === undefined) delete entry.email;
    else entry.email = email;
    if (Object.keys(entry).length > 0) chats[String(chatId)] = entry;
    else delete chats[String(chatId)];
    const next: StoreData = { ...this.data, chats };
    // Only update memory once the file is safely written.
    atomicWriteJson(this.file, next);
    this.data = next;
  }
}
