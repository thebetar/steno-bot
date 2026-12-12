import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ProcessTimeout, ProgramNotFound, runProcess } from "../src/proc.ts";
import { fakeProgram, tmpDir } from "./helpers.ts";

test("returns output and exit code, passes stdin", async () => {
  const res = await runProcess(process.execPath, ["-e", "process.stdin.on('data', d => process.stdout.write(String(d).toUpperCase()))"], {
    input: "hi", timeoutMs: 10_000,
  });
  assert.equal(res.stdout, "HI");
  assert.equal(res.code, 0);
});

test("arguments are passed literally (no shell)", async () => {
  const dir = tmpDir();
  const marker = path.join(dir, "pwned");
  const res = await runProcess(process.execPath, ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", `$(touch ${marker})`, "; rm -rf x", "`id`"], { timeoutMs: 10_000 });
  assert.deepEqual(JSON.parse(res.stdout), [`$(touch ${marker})`, "; rm -rf x", "`id`"]);
  assert.equal(existsSync(marker), false);
});

test("missing program gives ProgramNotFound", async () => {
  await assert.rejects(runProcess("/nonexistent/prog", [], { timeoutMs: 1000 }), ProgramNotFound);
});

test("timeout kills the whole process group, grandchildren included", async () => {
  const dir = tmpDir();
  const pidFile = path.join(dir, "child.pid");
  const prog = fakeProgram(dir, "slow", `
const { spawn } = require("node:child_process");
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setTimeout(() => {}, 60000);
`);
  const start = Date.now();
  await assert.rejects(runProcess(prog, [], { timeoutMs: 1000 }), ProcessTimeout);
  assert.ok(Date.now() - start < 10_000);
  const child = Number(readFileSync(pidFile, "utf8"));
  await new Promise((r) => setTimeout(r, 200));
  let alive = true;
  try {
    process.kill(child, 0);
    const state = readFileSync(`/proc/${child}/stat`, "utf8").split(" ")[2];
    alive = state !== "Z";
  } catch {
    alive = false;
  }
  assert.equal(alive, false);
});

test("output is capped", async () => {
  const res = await runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(100000))"], { timeoutMs: 10_000, maxOutput: 1000 });
  assert.equal(res.stdout.length, 1000);
});
