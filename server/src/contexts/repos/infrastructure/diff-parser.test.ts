import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_LINE_CHARS, MAX_PATCH_BYTES, parseDiff } from "#contexts/repos/infrastructure/diff-parser.js";

test("long patches are cut at the end of a line", () => {
  const line = `+${"ñ".repeat(99)}\n`;
  const { patch, truncated } = parseDiff(Buffer.from(`--- a/x\n+++ b/x\n@@ -0,0 +1,900 @@\n${line.repeat(900)}`), false);

  assert.equal(truncated, true);
  assert.ok(Buffer.byteLength(patch) <= MAX_PATCH_BYTES);
  assert.ok(Buffer.byteLength(patch) > MAX_PATCH_BYTES - 300);
  assert.ok(patch.endsWith(line));
});

test("long lines are cut without breaking a character, and the next lines are kept", () => {
  const { patch, truncated } = parseDiff(Buffer.from(`@@ -1 +1,2 @@\n+${"😀".repeat(2000)}\n+next\n`), false);
  const [, long = "", next] = patch.split("\n");

  assert.equal(truncated, true);
  assert.equal(long, `+${"😀".repeat((MAX_LINE_CHARS - 2) / 2)}`);
  assert.equal(next, "+next");
});

test("if git was cut, a half line is dropped unless it's a long one", () => {
  assert.deepEqual(parseDiff(Buffer.from("@@ -0,0 +1,2 @@\n+one\n+tw"), true), {
    binary: false,
    patch: "@@ -0,0 +1,2 @@\n+one\n",
    truncated: true,
  });
  assert.equal(parseDiff(Buffer.from(`@@ -0,0 +1 @@\n+${"x".repeat(5000)}`), true).patch.length, "@@ -0,0 +1 @@\n".length + MAX_LINE_CHARS + 1);
});
