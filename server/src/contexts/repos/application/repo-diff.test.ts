import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { GitRunner } from "#contexts/repos/infrastructure/git-runner.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
const root = join(temp.path, "root");
mkdirSync(root);
const { get, close } = await startTestServer([root]);
after(() => {
  close();
  temp.remove();
});

async function getId(name: string): Promise<string> {
  const { body } = await get("/api/repos");
  return body.repos.find((repo: { name: string }) => repo.name === name).id;
}

async function getDiff(name: string, path: string, staged = false) {
  const { status, body } = await get("/api/diff", { repo: await getId(name), path, staged: String(staged) });
  assert.equal(status, 200, `${path}: ${body.message}`);
  assert.ok(!JSON.stringify(body).includes(temp.path));
  return body;
}

test("staged and unstaged diffs of the same file", async () => {
  const repo = new TestRepo(join(root, "sides"));
  repo.write("a b/año.txt", "one\n");
  repo.commitAll();
  repo.write("a b/año.txt", "two\n");
  repo.git("add", "-A");
  repo.write("a b/año.txt", "three\n");

  const file = { path: "a b/año.txt", status: "modified", kind: "text", truncated: false };
  assert.deepEqual(await getDiff("sides", file.path, true), { ...file, patch: "@@ -1 +1 @@\n-one\n+two\n" });
  assert.deepEqual(await getDiff("sides", file.path), { ...file, patch: "@@ -1 +1 @@\n-two\n+three\n" });
});

test("renamed, deleted, untracked and mode changes", async () => {
  const repo = new TestRepo(join(root, "kinds"));
  repo.write("old.txt", "1\n2\n3\n4\n5\n");
  repo.write("pure.txt", "same\n");
  repo.write("deleted.txt", "bye\n");
  repo.write("script.sh", "ls\n");
  repo.commitAll();
  repo.git("mv", "old.txt", "new.txt");
  repo.git("mv", "pure.txt", "moved.txt");
  repo.write("new.txt", "1\n2\n3\n4\n6\n");
  repo.git("add", "-A");
  repo.write("new.txt", "1\n2\n3\n4\n7\n");
  rmSync(join(repo.path, "deleted.txt"));
  chmodSync(join(repo.path, "script.sh"), 0o755);
  repo.write("untracked file.txt", "hi\n");
  repo.write("empty.txt", "");

  assert.deepEqual(await getDiff("kinds", "new.txt", true), {
    path: "new.txt",
    oldPath: "old.txt",
    status: "renamed",
    kind: "text",
    patch: "@@ -2,4 +2,4 @@\n 2\n 3\n 4\n-5\n+6\n",
    truncated: false,
  });
  const unstaged = await getDiff("kinds", "new.txt");
  assert.equal(unstaged.status, "modified");
  assert.equal(unstaged.oldPath, undefined);
  assert.match(unstaged.patch, /-6\n\+7\n$/);

  assert.equal((await getDiff("kinds", "moved.txt", true)).patch, "");
  assert.equal((await getDiff("kinds", "deleted.txt")).patch, "@@ -1 +0,0 @@\n-bye\n");
  assert.equal((await getDiff("kinds", "script.sh")).patch, "");
  assert.deepEqual(await getDiff("kinds", "untracked file.txt"), {
    path: "untracked file.txt",
    status: "untracked",
    kind: "text",
    patch: "@@ -0,0 +1 @@\n+hi\n",
    truncated: false,
  });
  assert.equal((await getDiff("kinds", "empty.txt")).patch, "");
});

test("names that git could take for something else", async () => {
  const repo = new TestRepo(join(root, "names"));
  const names = ["[id].tsx", ":(top)x", "*.ts", "-", "--output=x", "-a.txt"];
  repo.write("other.ts", "other\n");
  names.forEach((name) => repo.write(name, `untracked ${name}\n`));

  for (const name of names) {
    assert.equal((await getDiff("names", name)).patch, `@@ -0,0 +1 @@\n+untracked ${name}\n`);
  }

  repo.git("add", "-A");
  for (const name of names) {
    assert.equal((await getDiff("names", name, true)).patch, `@@ -0,0 +1 @@\n+untracked ${name}\n`);
  }
});

test("names that are not UTF-8 are listed, but their diff can't be asked for", async () => {
  const repo = new TestRepo(join(root, "latin1"));
  writeFileSync(Buffer.concat([Buffer.from(`${repo.path}/a`), Buffer.from([0xf1]), Buffer.from("o.txt")]), "a\n");
  repo.git("add", "-A");
  const id = await getId("latin1");

  const { body } = await get("/api/status", { repo: id });
  assert.equal(body.files[0].path, "a\ufffdo.txt");
  assert.deepEqual(await get("/api/diff", { repo: id, path: "a\ufffdo.txt", staged: "true" }), {
    status: 400,
    body: { message: "Only files with UTF-8 names can be read" },
  });
});

test("binary files, repos inside the repo and conflicts have no patch", async () => {
  const repo = new TestRepo(join(root, "special"));
  repo.write("tracked.bin", Buffer.from([0, 1, 2]));
  repo.write("a.txt", "base\n");
  repo.commitAll();
  repo.git("checkout", "-q", "-b", "other");
  repo.write("a.txt", "other\n");
  repo.commitAll();
  repo.git("checkout", "-q", "main");
  repo.write("a.txt", "main\n");
  repo.commitAll();
  assert.throws(() => repo.git("merge", "other"));
  repo.write("tracked.bin", Buffer.from([0, 1, 3]));
  repo.write("untracked.bin", Buffer.from([0, 1, 2]));
  const nested = new TestRepo(join(repo.path, "nested"));
  nested.write("b.txt", "b\n");
  nested.commitAll();

  const expected = { "tracked.bin": "binary", "untracked.bin": "binary", "nested/": "submodule", "a.txt": "conflict" };
  for (const [path, kind] of Object.entries(expected)) {
    const body = await getDiff("special", path);
    assert.equal(body.kind, kind, path);
    assert.equal(body.patch, null);
  }

  repo.git("add", "nested");
  assert.equal((await getDiff("special", "nested", true)).kind, "submodule");
});

test("big diffs are cut and say so", async () => {
  const repo = new TestRepo(join(root, "big"));
  repo.write("lines.txt", "line\n".repeat(50_000));
  repo.write("minified.js", "x".repeat(6_000_000));

  const lines = await getDiff("big", "lines.txt");
  assert.equal(lines.truncated, true);
  assert.ok(lines.patch.length <= 64 * 1024);
  assert.ok(lines.patch.endsWith("\n+line\n"));

  const minified = await getDiff("big", "minified.js");
  assert.equal(minified.truncated, true);
  assert.equal(minified.patch.split("\n")[1].length, 1000);
});

test("repos without commits", async () => {
  const repo = new TestRepo(join(root, "no-commits"));
  repo.write("a.txt", "a\n");
  repo.git("add", "a.txt");
  repo.write("a.txt", "b\n");

  assert.equal((await getDiff("no-commits", "a.txt", true)).patch, "@@ -0,0 +1 @@\n+a\n");
  assert.equal((await getDiff("no-commits", "a.txt")).patch, "@@ -1 +1 @@\n-a\n+b\n");
});

test("only changed files can be read, so there is no way out of the repo", async () => {
  writeFileSync(join(root, "secret.txt"), "secret\n");
  const outside = join(temp.path, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "tracked.txt"), "secret\n");

  const repo = new TestRepo(join(root, "escape"));
  repo.write(".gitignore", ".env\n");
  repo.write("folder/tracked.txt", "safe\n");
  repo.write("clean.txt", "clean\n");
  repo.commitAll();
  repo.write(".env", "TOKEN=secret\n");
  repo.write("new.txt", "new\n");
  symlinkSync(outside, join(repo.path, "link"));
  // A tracked folder replaced with a link to the outside
  renameSync(join(repo.path, "folder"), join(temp.path, "folder-old"));
  symlinkSync(outside, join(repo.path, "folder"));

  const repoId = await getId("escape");
  const paths = [
    "../secret.txt",
    "folder/../../secret.txt",
    "./new.txt",
    join(root, "secret.txt"),
    "/etc/passwd",
    ".git/config",
    ".env",
    "clean.txt",
    "link/tracked.txt",
    "new.txt\0",
    ".",
  ];
  for (const path of paths) {
    for (const staged of ["true", "false"]) {
      assert.deepEqual(
        await get("/api/diff", { repo: repoId, path, staged }),
        { status: 404, body: { message: "The file has no changes of this kind" } },
        path,
      );
    }
  }

  // The links themselves are changes, but not where they point to
  for (const path of ["link", "folder"]) {
    const body = await getDiff("escape", path);
    assert.equal(body.kind, "symlink");
    assert.equal(body.patch, null);
  }
  const tracked = await getDiff("escape", "folder/tracked.txt");
  assert.equal(tracked.status, "deleted");
  assert.equal(tracked.patch, "@@ -1 +0,0 @@\n-safe\n");

  repo.git("add", "link");
  assert.equal((await getDiff("escape", "link", true)).kind, "symlink");
});

test("external diffs and converters are not run", async () => {
  const repo = new TestRepo(join(root, "programs"));
  repo.write(".gitattributes", "*.txt diff=evil filter=evil\n");
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "b\n");
  repo.write("new.txt", "new\n");

  const markers = ["external", "command", "textconv", "clean"].map((name) => join(temp.path, `ran-${name}`));
  const [external = "", command = "", textconv = "", clean = ""] = markers;
  repo.git("config", "diff.external", `touch '${external}'; true`);
  repo.git("config", "diff.evil.command", `touch '${command}'; true`);
  repo.git("config", "diff.evil.textconv", `touch '${textconv}'; cat`);
  repo.git("config", "filter.evil.clean", `touch '${clean}'; cat`);
  // These only change the format
  repo.git("config", "color.ui", "always");
  repo.git("config", "diff.context", "0");
  repo.git("config", "diff.noprefix", "true");

  assert.equal((await getDiff("programs", "a.txt")).patch, "@@ -1 +1 @@\n-a\n+b\n");
  assert.equal((await getDiff("programs", "new.txt")).patch, "@@ -0,0 +1 @@\n+new\n");
  assert.deepEqual(markers.map((marker) => existsSync(marker)), [false, false, false, false]);
});

test("asking for a diff doesn't write the index", async () => {
  const repo = new TestRepo(join(root, "read-only"));
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "b\n");
  repo.git("add", "-A");
  // Same content with another date, which is when git diff refreshes the index
  utimesSync(join(repo.path, "a.txt"), 0, 0);
  const indexPath = join(repo.path, ".git", "index");
  const index = readFileSync(indexPath);

  await getDiff("read-only", "a.txt", true);
  await new GitRunner().run(repo.path, ["diff", "--", "a.txt"], { maxBytes: 1000 });

  assert.deepEqual(readFileSync(indexPath), index);
});

test("invalid parameters", async () => {
  const repo = await getId("sides");

  assert.equal((await get("/api/diff", { path: "a.txt" })).status, 400);
  assert.equal((await get("/api/diff", { repo })).status, 400);
  assert.equal((await get("/api/diff", { repo, path: "" })).status, 400);
  assert.deepEqual(await get("/api/diff", { repo, path: "a.txt", staged: "yes" }), {
    status: 400,
    body: { message: 'staged must be "true" or "false"' },
  });
  assert.equal((await get("/api/diff", { repo: "0123456789ab", path: "a.txt" })).status, 404);
});
