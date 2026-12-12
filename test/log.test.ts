import assert from "node:assert/strict";
import { test } from "node:test";
import { logger, redact, setSecrets, setSink } from "../src/log.ts";

test("secrets are redacted from messages and error stacks", () => {
  const lines: string[] = [];
  setSink((l) => lines.push(l));
  setSecrets(["123456:SECRET", "pw!"]);
  const err = new Error("url https://api.telegram.org/bot123456:SECRET/getMe");
  logger("x").error("pw is", "pw!", err);
  const out = lines.join("\n");
  assert.ok(!out.includes("123456:SECRET") && !out.includes("pw!"));
  assert.ok(out.includes("pw is [REDACTED]") && out.includes("bot[REDACTED]/getMe"));
  assert.equal(redact("x 123456:SECRET y"), "x [REDACTED] y");
  setSecrets([]);
});
