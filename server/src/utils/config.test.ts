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

test("write is optional, but it must be true or false", () => {
  const device = { name: "3ds", keyHash: "a".repeat(64) };
  const parse = (extra: object) => parseConfig(JSON.stringify({ roots: [], devices: [{ ...device, ...extra }] }));

  assert.equal(parse({}).devices[0]?.write, undefined);
  assert.equal(parse({ write: true }).devices[0]?.write, true);
  assert.equal(parse({ write: false }).devices[0]?.write, false);
  for (const write of ["true", 1, null]) {
    assert.throws(() => parse({ write }), /keyHash.*"write"/, String(write));
  }
});

test("the server needs at least one root, and it must be a folder", () => {
  const path = join(dir, "roots.json");

  writeFileSync(path, '{"roots":[],"devices":[]}');
  assert.throws(() => loadServerConfig(path), /at least one folder/);

  writeFileSync(path, JSON.stringify({ roots: [path], devices: [] }));
  assert.throws(() => loadServerConfig(path), /not a folder/);
});
