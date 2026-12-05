import test from "node:test";
import assert from "node:assert/strict";
import {
  capEntries,
  formatBytes,
  formatDuration,
  hostMatchPattern,
  safeJson,
  sanitizeUrl,
  truncate
} from "../lib/core.mjs";

test("sanitizeUrl removes credentials and redacts secret query values", () => {
  const value = sanitizeUrl("https://user:pass@example.com/chapter?token=abc123&lang=en");
  assert.match(value, /^https:\/\/example\.com\/chapter/);
  assert.doesNotMatch(value, /user|pass|abc123/);
  assert.match(value, /lang=en/);
  const signed = sanitizeUrl("https://cdn.example.test/file?client_secret=top-secret&X-Amz-Signature=signed-value&chapter=4");
  assert.doesNotMatch(signed, /top-secret|signed-value/);
  assert.match(signed, /chapter=4/);
});



test("format helpers handle regular, boundary and invalid values", () => {
  assert.equal(formatDuration(42), "42 ms");
  assert.equal(formatDuration(1250), "1.25 s");
  assert.equal(formatDuration(-1), "-");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(Number.NaN), "-");
});

test("hostMatchPattern accepts HTTP and HTTPS and rejects other protocols", () => {
  assert.equal(hostMatchPattern("https://example.com/path"), "https://example.com/*");
  assert.equal(hostMatchPattern("http://localhost:8080/"), "http://localhost/*");
  assert.throws(() => hostMatchPattern("file:///tmp/page.html"), /HTTP and HTTPS/);
});

test("capEntries keeps the newest entries and handles invalid input", () => {
  assert.deepEqual(capEntries([1, 2, 3, 4], 2), [3, 4]);
  assert.deepEqual(capEntries(null, 2), []);
});

test("safeJson handles cyclic values and bigint", () => {
  const value = { count: 4n };
  value.self = value;
  assert.match(safeJson(value), /Unserializable|BigInt/);
  assert.equal(safeJson({ count: 4n }), '{"count":"4n"}');
});

test("truncate applies a visible cap", () => {
  assert.equal(truncate("abcdef", 3), "abc… [truncated]");
  assert.equal(truncate("abc", 3), "abc");
});
