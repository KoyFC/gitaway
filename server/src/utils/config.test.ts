import assert from "node:assert/strict";
import {
  lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { getStatePath, loadServerConfig, parseConfig, readConfig, writeConfig } from "#utils/config.js";

const dir = mkdtempSync(join(tmpdir(), "gitaway-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a written config can be read back and only its owner can open it", () => {
  const path = join(dir, "nested", "config.json");
  const config = { roots: [dir], devices: [{ name: "3ds", keyHash: "a".repeat(64) }] };

  writeConfig(path, config);

  assert.deepEqual(readConfig(path), config);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a missing config is null for the scripts and an empty one for the server", () => {
  const path = join(dir, "missing.json");

  assert.equal(readConfig(path), null);
  assert.deepEqual(loadServerConfig(path), { roots: [], devices: [] });
});

test("invalid configs are rejected", () => {
  assert.throws(() => parseConfig("{"), /not valid JSON/);
  assert.throws(() => parseConfig("[]"), /must contain a JSON object/);
  assert.throws(() => parseConfig('{"roots":["relative"],"devices":[]}'), /absolute paths/);
  assert.throws(() => parseConfig('{"roots":[],"devices":[{"name":"3ds","keyHash":"plain-key"}]}'), /keyHash/);
});

test("write is optional, and can be true, false or a list of absolute paths", () => {
  const device = { name: "3ds", keyHash: "a".repeat(64) };
  const parse = (extra: object) => parseConfig(JSON.stringify({ roots: [], devices: [{ ...device, ...extra }] }));

  assert.equal(parse({}).devices[0]?.write, undefined);
  assert.equal(parse({ write: true }).devices[0]?.write, true);
  assert.equal(parse({ write: false }).devices[0]?.write, false);
  for (const write of [[], ["/home/you/app", "/srv/web"]]) {
    assert.deepEqual(parse({ write }).devices[0]?.write, write);
  }
  for (const write of ["true", 1, null, {}, ["app"], ["/srv/web", 1], [""]]) {
    assert.throws(() => parse({ write }), /keyHash.*"write"/, String(write));
  }
});

test("the server starts without folders, or with one that is missing", () => {
  const path = join(dir, "roots.json");

  writeFileSync(path, '{"roots":[],"devices":[]}');
  assert.deepEqual(loadServerConfig(path).roots, []);

  writeFileSync(path, JSON.stringify({ roots: [join(dir, "not-there")], devices: [] }));
  assert.deepEqual(loadServerConfig(path).roots, [join(dir, "not-there")]);

  writeFileSync(path, "{");
  assert.throws(() => loadServerConfig(path), /not valid JSON/);
});

test("lan is optional, and needs the name of an interface", () => {
  const parse = (lan: unknown) => parseConfig(JSON.stringify({ roots: [], devices: [], lan }));

  assert.equal(parseConfig('{"roots":[],"devices":[]}').lan, undefined);
  assert.deepEqual(parse({ interface: "wlan0" }).lan, { interface: "wlan0" });
  assert.deepEqual(parse({ interface: "wlan0", port: 9000 }).lan, { interface: "wlan0", port: 9000 });
  for (const lan of [null, true, "wlan0", {}, { interface: "" }, { interface: "wlan0", port: 0 },
    { interface: "wlan0", port: "8421" }, { interface: "wlan0", port: 70_000 }]) {
    assert.throws(() => parse(lan), /lan must be/, JSON.stringify(lan));
  }
});

test("writing a config keeps what is not known", () => {
  const path = join(dir, "kept.json");
  const config = {
    roots: [dir],
    devices: [{ name: "3ds", keyHash: "a".repeat(64), write: true, note: "mine" }],
    lan: { interface: "wlan0", later: 1 },
    somethingElse: { a: [1] },
  };
  writeFileSync(path, JSON.stringify(config));

  writeConfig(path, readConfig(path)!);

  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), config);
});

test("writing through a symbolic link keeps the link and leaves no temporary file", () => {
  const folder = join(dir, "linked");
  mkdirSync(join(folder, "real"), { recursive: true });
  const target = join(folder, "real", "config.json");
  const link = join(folder, "config.json");
  writeFileSync(target, "{}", { mode: 0o644 });
  symlinkSync(target, link);
  const config = { roots: [dir], devices: [] };

  writeConfig(link, config);

  assert.ok(lstatSync(link).isSymbolicLink());
  assert.deepEqual(readConfig(target), config);
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(folder), ["config.json", "real"]);
  assert.deepEqual(readdirSync(join(folder, "real")), ["config.json"]);
});

test("a config that can't be written leaves no temporary file", () => {
  const folder = join(dir, "failed");
  // A folder can't be replaced with a file
  mkdirSync(join(folder, "config.json"), { recursive: true });

  assert.throws(() => writeConfig(join(folder, "config.json"), { roots: [], devices: [] }));
  assert.deepEqual(readdirSync(folder), ["config.json"]);
});

test("the history is where GITAWAY_STATE says, beside a given config, or in the state folder", (t) => {
  const names = ["GITAWAY_STATE", "GITAWAY_CONFIG", "XDG_STATE_HOME", "HOME"];
  const saved = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });
  for (const name of names) {
    delete process.env[name];
  }
  process.env.HOME = dir;

  assert.equal(getStatePath(), join(dir, ".local", "state", "gitaway", "commits.jsonl"));
  process.env.XDG_STATE_HOME = "";
  assert.equal(getStatePath(), join(dir, ".local", "state", "gitaway", "commits.jsonl"));
  process.env.XDG_STATE_HOME = join(dir, "state");
  assert.equal(getStatePath(), join(dir, "state", "gitaway", "commits.jsonl"));
  process.env.GITAWAY_CONFIG = join(dir, "other", "config.json");
  assert.equal(getStatePath(), join(dir, "other", "commits.jsonl"));
  process.env.GITAWAY_STATE = join(dir, "history.jsonl");
  assert.equal(getStatePath(), join(dir, "history.jsonl"));
});
