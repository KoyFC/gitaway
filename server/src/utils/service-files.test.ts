import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { getDesktopEntry, getLauncher, getUnit, readUnitVariable } from "#utils/service-files.js";
import { createTempDir } from "#utils/test-repo.js";

// Paths with what each format treats as special

const temp = createTempDir();
after(() => temp.remove());

const WEIRD = `a b %h $HOME "q" 'a' \`c\` \\d`;

function createProgram(path: string, script = ""): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
}

// Whether the program that validates a format is here
function has(program: string): boolean {
  return spawnSync(program, ["--version"]).error === undefined;
}

test("the unit escapes each path as systemd reads it", () => {
  const unit = getUnit({
    node: "/opt/a b/100%/$x/node",
    script: `/home/a "b" \\ 100% $HOME/index.js`,
    path: ["/opt/a b/100%/$x", "/usr/bin"],
    env: { XDG_STATE_HOME: `/s "t" \\ 50% $u` },
  });

  const lines = unit.split("\n");
  assert.ok(lines.includes(`ExecStart="/opt/a b/100%%/$x/node" "/home/a \\"b\\" \\\\ 100%% $$HOME/index.js"`), unit);
  assert.ok(lines.includes(`Environment="PATH=/opt/a b/100%%/$x:/usr/bin"`), unit);
  assert.ok(lines.includes(`Environment="XDG_STATE_HOME=/s \\"t\\" \\\\ 50%% $u"`), unit);
  assert.equal(readUnitVariable(unit, "XDG_STATE_HOME"), `/s "t" \\ 50% $u`);
  assert.equal(readUnitVariable(unit, "GNUPGHOME"), undefined);
  for (const line of ["# Created by gitaway", "KillMode=mixed", "TimeoutStopSec=60", "Restart=on-failure", "WantedBy=default.target"]) {
    assert.ok(lines.includes(line), line);
  }
  assert.doesNotMatch(unit, /UMask|PrivateTmp|GITAWAY_/);
});

test("what can't be written in a file is refused", () => {
  const unit = (node: string, path = ["/usr/bin"], script = "/s") => () => getUnit({ node, script, path, env: {} });

  assert.throws(unit(`/a"b/node`), /quotes or backslashes/);
  assert.throws(unit(`/a'b/node`), /quotes or backslashes/);
  assert.throws(unit("/a\\b/node"), /quotes or backslashes/);
  assert.throws(unit("/node", ["/a:b"]), /colon/);
  assert.throws(unit("/a\nb/node"), /line break/);
  assert.throws(unit("/node", ["/usr/bin"], "/a\r"), /line break/);
  assert.throws(() => getLauncher("/node", "/a\nrm -rf x"), /line break/);
  assert.throws(() => getDesktopEntry("/a\nExec=x"), /line break/);
  assert.throws(() => getDesktopEntry("/a=b/gitaway"), /"="/);
});

test("the menu entry quotes the path of the launcher twice", () => {
  const entry = getDesktopEntry(`/h a/%u/$x/"q"/\`c\`/b\\s/gitaway`);

  assert.ok(entry.split("\n").includes(`Exec="/h a/%%u/\\\\$x/\\\\"q\\\\"/\\\\\`c\\\\\`/b\\\\\\\\s/gitaway"`), entry);
  assert.ok(entry.startsWith("# Created by gitaway\n[Desktop Entry]\n"));
  // A name of the icon themes, so there is no file to install
  assert.ok(entry.split("\n").includes("Icon=network-server"));
});

test("sh runs the launcher with the paths as they are", () => {
  const folder = join(temp.path, WEIRD);
  const node = createProgram(join(folder, "node"), `printf '%s\\n' "$@"`);
  const launcher = createProgram(join(temp.path, "launcher"));
  const cli = join(folder, "cli.js");
  writeFileSync(launcher, getLauncher(node, cli), { mode: 0o755 });

  assert.equal(execFileSync(launcher, ["uninstall", "a b"], { encoding: "utf8" }), `${cli}\nuninstall\na b\n`);
});

test("systemd accepts the unit", { skip: !has("systemd-analyze") }, (t: TestContext) => {
  const node = createProgram(join(temp.path, "a b %h $x", "node"));
  const script = join(temp.path, WEIRD, "index.js");
  const file = join(temp.path, "gitaway-check.service");
  writeFileSync(file, getUnit({ node, script, path: [dirname(node), "/usr/bin"], env: { GNUPGHOME: WEIRD } }));

  // Only of this file, as it says problems of others too
  const { status, stderr } = spawnSync("systemd-analyze", ["--user", "verify", file], {
    encoding: "utf8", env: { ...process.env, XDG_RUNTIME_DIR: temp.path },
  });
  if (status !== 0 && /Failed to (initialize|connect)/.test(stderr)) {
    return t.skip("systemd-analyze can't run here");
  }
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stderr, /gitaway-check/);
});

test("the menu entry is valid", { skip: !has("desktop-file-validate") }, () => {
  const file = join(temp.path, "gitaway.desktop");
  writeFileSync(file, getDesktopEntry(join(temp.path, `a b %u $x "q" \`c\` \\d`, "gitaway")));

  const { status, stdout } = spawnSync("desktop-file-validate", [file], { encoding: "utf8" });

  assert.equal(status, 0, stdout);
});
