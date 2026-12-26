import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadServerConfig, parseConfig, readConfig, writeConfig } from "#utils/config.js";

const dir = mkdtempSync(join(tmpdir(), "gitaway-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a written config can be read back and only its owner can open it", () => {
  const path = join(dir, "nested", "config.json");
  const config = { roots: [dir], devices: [{ name: "3ds", keyHash: "a".repeat(64) }] };

  writeConfig(path, config);

  assert.deepEqual(readConfig(path), config);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a missing config is null for the scripts and an error for the server", () => {
  const path = join(dir, "missing.json");

  assert.equal(readConfig(path), null);
  assert.throws(() => loadServerConfig(path), /Config file not found/);
});

test("invalid configs are rejected", () => {
  assert.throws(() => parseConfig("{"), /not valid JSON/);
  assert.throws(() => parseConfig("[]"), /must contain a JSON object/);
  assert.throws(() => parseConfig('{"roots":["relative"],"devices":[]}'), /absolute paths/);
  assert.throws(() => parseConfig('{"roots":[],"devices":[{"name":"3ds","keyHash":"plain-key"}]}'), /keyHash/);
});

test("the server needs at least one root, and it must be a folder", () => {
  const path = join(dir, "roots.json");

  writeFileSync(path, '{"roots":[],"devices":[]}');
  assert.throws(() => loadServerConfig(path), /at least one folder/);

  writeFileSync(path, JSON.stringify({ roots: [path], devices: [] }));
  assert.throws(() => loadServerConfig(path), /not a folder/);
});
