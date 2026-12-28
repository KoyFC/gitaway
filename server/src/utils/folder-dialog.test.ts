import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFolderDialog, getDesktopVariables } from "#utils/folder-dialog.js";
import { createTempDir } from "#utils/test-repo.js";

// The programs are made up, so that no window is opened and systemctl is not called

const temp = createTempDir();
after(() => temp.remove());

let count = 0;

// A folder for the PATH with programs that are shell scripts
function programs(scripts: Record<string, string>): string {
  const folder = join(temp.path, `bin-${++count}`);
  mkdirSync(folder);
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  return folder;
}

function dialog(PATH: string, env: NodeJS.ProcessEnv = { DISPLAY: ":0" }, output = "", timeoutMs?: number) {
  return createFolderDialog({
    env: { PATH, ...env },
    readUserEnvironment: async () => output,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
}

const never = new AbortController().signal;

test("the chosen path is given, with its spaces", async () => {
  const path = programs({ zenity: `printf '%s\\n' "/home/a folder "` });

  assert.equal(dialog(path).isAvailable(), true);
  assert.deepEqual(await dialog(path).choose(never), { status: "done", path: "/home/a folder " });
});

test("cancelling gives no path, and any other end is a failure", async () => {
  assert.deepEqual(await dialog(programs({ zenity: "exit 1" })).choose(never), { status: "done", path: null });
  assert.deepEqual(await dialog(programs({ zenity: "echo /x; exit 5" })).choose(never), { status: "failed" });
});

test("kdialog is first on KDE, and zenity first anywhere else", async () => {
  const path = programs({ zenity: "echo /zenity", kdialog: "echo /kdialog" });

  assert.deepEqual(await dialog(path).choose(never), { status: "done", path: "/zenity" });
  const kde = dialog(path, { DISPLAY: ":0" }, "XDG_CURRENT_DESKTOP=KDE\n");
  assert.deepEqual(await kde.choose(never), { status: "done", path: "/kdialog" });
});

test("without a program or without a desktop there is no window", async () => {
  assert.equal(dialog(programs({})).isAvailable(), false);
  assert.deepEqual(await dialog(programs({})).choose(never), { status: "unavailable" });
  const path = programs({ zenity: "echo /x" });
  assert.deepEqual(await dialog(path, {}).choose(never), { status: "unavailable" });
});

test("the desktop variables of systemd are the ones used", async () => {
  const path = programs({ zenity: `echo "$WAYLAND_DISPLAY|$DISPLAY|$XAUTHORITY|$OTHER"` });
  const output = "WAYLAND_DISPLAY=wayland-1\nXAUTHORITY=$'/run/a\\'b'\nDISPLAY=$'broken\\q'\nOTHER=x\n";

  assert.deepEqual(
    await dialog(path, { DISPLAY: ":7" }, output).choose(never),
    { status: "done", path: "wayland-1|:7|/run/a'b|" },
  );
});

test("only the needed variables are read, and one that can't be read is left out", () => {
  assert.deepEqual(
    getDesktopVariables("DISPLAY=:0\nPATH=/x\nXAUTHORITY=$'/a b\\\\c'\nWAYLAND_DISPLAY=\"x\"\nXDG_CURRENT_DESKTOP=$'no\n"),
    { DISPLAY: ":0", XAUTHORITY: "/a b\\c" },
  );
});

test("the window is closed after its time, or when it is no longer wanted", { timeout: 10_000 }, async () => {
  const marker = join(temp.path, "ran");
  const path = programs({ zenity: `: > ${marker}\nexec /bin/sleep 30` });

  assert.deepEqual(await dialog(path, { DISPLAY: ":0" }, "", 100).choose(never), { status: "done", path: null });

  const abort = new AbortController();
  const result = dialog(path).choose(abort.signal);
  setTimeout(() => abort.abort(), 100);
  assert.deepEqual(await result, { status: "done", path: null });

  const unwanted = programs({ zenity: `: > ${marker}-unwanted` });
  assert.deepEqual(await dialog(unwanted).choose(AbortSignal.abort()), { status: "done", path: null });
  assert.ok(!existsSync(`${marker}-unwanted`));
});
