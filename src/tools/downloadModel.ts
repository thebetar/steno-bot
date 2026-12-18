// Download the configured whisper.cpp model and verify its SHA-256.
// Usage: npm run download-model   (or: node src/tools/downloadModel.ts [--if-missing] [model-name])
// --if-missing: do nothing when the file already exists (no checksum pass; used at container start).

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, createReadStream, statSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ConfigError, loadSettings } from "../config.ts";
import { KNOWN_MODELS, modelFileName, modelUrl } from "../models.ts";

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

export async function downloadModel(
  name: string, dest: string, log: (s: string) => void = console.log,
  opts: { ifMissing?: boolean; fetchFn?: typeof fetch } = {},
): Promise<void> {
  const known = KNOWN_MODELS[name];
  if (existsSync(dest) && opts.ifMissing) {
    log(`Model present: ${dest}`);
    return;
  }
  if (existsSync(dest)) {
    if (!known) {
      log(`Model already present: ${dest}`);
      return;
    }
    log(`Model present at ${dest}; verifying checksum ...`);
    if ((await sha256File(dest)) === known.sha256) {
      log("Checksum OK.");
      return;
    }
    log("Checksum mismatch; downloading again.");
  }
  if (!known) log(`Note: ${name} is not in the list of known models; its checksum cannot be verified.`);

  mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const url = modelUrl(name);
  log(`Downloading ${url}`);
  const res = await (opts.fetchFn ?? fetch)(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? known?.size ?? 0);
  const hash = createHash("sha256");
  let received = 0;
  let lastPct = -10;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      received += chunk.length;
      if (total > 0) {
        const pct = Math.floor((received / total) * 100);
        if (pct >= lastPct + 10) {
          lastPct = pct;
          log(`  ${pct}% (${Math.round(received / 1e6)} MB)`);
        }
      }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), meter, createWriteStream(part, { mode: 0o644 }));
    const digest = hash.digest("hex");
    if (known && (digest !== known.sha256 || statSync(part).size !== known.size)) {
      throw new Error(`checksum mismatch for ${modelFileName(name)} (got ${digest})`);
    }
    renameSync(part, dest);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
  log(known ? "Done; checksum verified." : "Done.");
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const ifMissing = args.includes("--if-missing");
  const explicit = args.find((a) => !a.startsWith("--"));
  let name: string;
  let dest: string;
  try {
    const s = loadSettings();
    name = explicit ?? s.whisperModel;
    dest = explicit ? path.join(path.dirname(s.whisperModelPath), modelFileName(name)) : s.whisperModelPath;
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
      return 1;
    }
    throw err;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    console.error("Invalid model name.");
    return 2;
  }
  try {
    await downloadModel(name, dest, console.log, { ifMissing });
  } catch (err) {
    console.error(`Failed: ${(err as Error).message}`);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}
