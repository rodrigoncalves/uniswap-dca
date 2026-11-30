import { test } from "node:test";
import assert from "node:assert/strict";
import { logger, registerSecret, sanitizeForStorage, STORED_ERROR_MAX_LENGTH } from "./logger.js";

test("logger: an undefined field is skipped, not a crash (it used to throw inside redact)", (t) => {
  registerSecret("some-registered-secret"); // production always has some -- redact() only loops when it does
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  assert.doesNotThrow(() => logger.info("swap broadcast", { txHash: "0xabc", manualId: undefined }));
  assert.match(lines[0]!, /"txHash":"0xabc"/);
  assert.doesNotMatch(lines[0]!, /manualId/);
});

// sanitizeForStorage: what a failed run writes to runs.error (DECISIONS.md #36)

test("sanitizeForStorage: a registered secret is redacted, wherever it appears", () => {
  registerSecret("stored-error-secret-7731");
  assert.equal(sanitizeForStorage("key stored-error-secret-7731 here"), "key <redacted> here");
});

test("sanitizeForStorage: any URL is masked, even one nobody registered", () => {
  const out = sanitizeForStorage("upstream failed at https://rpc.example.test/v2/abc123 and http://10.0.0.1:8545/x");
  assert.equal(out, "upstream failed at <url> and <url>");
});

test("sanitizeForStorage: text longer than the bound is cut and marked", () => {
  const out = sanitizeForStorage("x".repeat(5000));
  assert.equal(out.length, STORED_ERROR_MAX_LENGTH);
  assert.ok(out.endsWith("…"));
});

test("sanitizeForStorage: a short clean message passes through unchanged", () => {
  assert.equal(sanitizeForStorage("no Transfer of WBTC"), "no Transfer of WBTC");
});
