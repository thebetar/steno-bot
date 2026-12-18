import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { downloadModel } from "../src/tools/downloadModel.ts";
import { KNOWN_MODELS } from "../src/models.ts";
import { tmpDir } from "./helpers.ts";

const quiet = () => {};

test("--if-missing: an existing file is left alone and nothing is fetched", async () => {
  const dest = path.join(tmpDir(), "ggml-x.bin");
  writeFileSync(dest, "existing");
  let fetched = false;
  const fetchFn = (async () => { fetched = true; return new Response("x"); }) as unknown as typeof fetch;
  await downloadModel("large-v3-turbo-q5_0", dest, quiet, { ifMissing: true, fetchFn });
  assert.equal(fetched, false);
  assert.equal(readFileSync(dest, "utf8"), "existing");
});

test("unknown model: downloaded via a .part file and renamed", async () => {
  const dest = path.join(tmpDir(), "models", "ggml-custom.bin");
  const fetchFn = (async () => new Response("MODELDATA")) as unknown as typeof fetch;
  await downloadModel("custom-test-model", dest, quiet, { fetchFn });
  assert.equal(readFileSync(dest, "utf8"), "MODELDATA");
  assert.equal(existsSync(`${dest}.part`), false);
});

test("known model with a wrong checksum is rejected and nothing is kept", async () => {
  const dest = path.join(tmpDir(), "ggml-small.bin");
  const fetchFn = (async () => new Response("not the real model")) as unknown as typeof fetch;
  await assert.rejects(downloadModel("small", dest, quiet, { fetchFn }), /checksum mismatch/);
  assert.equal(existsSync(dest), false);
  assert.equal(existsSync(`${dest}.part`), false);
  assert.notEqual(createHash("sha256").update("not the real model").digest("hex"), KNOWN_MODELS.small!.sha256);
});
