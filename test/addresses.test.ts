import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeEmail } from "../src/addresses.ts";

test("valid addresses are normalised", () => {
  assert.equal(normalizeEmail("someone@example.com"), "someone@example.com");
  assert.equal(normalizeEmail("  First.Last+tag@Sub.Example.NL "), "First.Last+tag@sub.example.nl");
  assert.equal(normalizeEmail("a_b-c%d@ex-ample.co.uk"), "a_b-c%d@ex-ample.co.uk");
  assert.equal(normalizeEmail("x@xn--80ak6aa92e.com"), "x@xn--80ak6aa92e.com");
});

const INVALID = [
  undefined, null, "", "plain", "a@b", "a@@b.com", "a@b@c.com", "@example.com", "a@.com",
  "a@example.", "a..b@example.com", ".a@example.com", "a.@example.com",
  "a b@example.com", "a@exa mple.com",
  "victim@example.com\r\nBcc: other@evil.com",
  "victim@example.com\nSubject: x",
  "a@example.com,b@example.com",
  "Name <a@example.com>",
  '"quoted"@example.com',
  "a@-example.com", "a@example-.com", "a@example.c0m", "a@example.c",
  "zoë@example.com", "a@exämple.com",
  "a\u0000@example.com", "a@exa\tmple.com",
  "x".repeat(65) + "@example.com",
  "a@" + "b".repeat(250) + ".com",
];

for (const raw of INVALID) {
  test(`rejects ${JSON.stringify(raw)?.slice(0, 40)}`, () => {
    assert.equal(normalizeEmail(raw as string | undefined), undefined);
  });
}
