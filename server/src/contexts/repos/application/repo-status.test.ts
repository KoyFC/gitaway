import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

async function getStatus(name: string) {
  const { status, body } = await get("/api/status", { repo: await getId(name) });
  assert.equal(status, 200);
  assert.match(body.snapshot, /^[0-9a-f]{32}$/);
  return body;
}

// The files without their version, which changes in every run
function withoutVersions(files: { version: string }[]) {
  return files.map(({ version, ...file }) => {
    assert.match(version, /^[0-9a-f]{16}$/);
    return file;
  });
}

test("each file has one status, compared with the last commit", async () => {
  const repo = new TestRepo(join(root, "changes"));
  for (const name of ["both", "staged", "unstaged", "deleted", "deleted-staged", "kept", "old name", "same", "lost"]) {
    repo.write(`${name}.txt`, `content of ${name}\n`);
  }
  repo.write(".gitignore", "ignored.txt\n");
  repo.commitAll();

  repo.write("both.txt", "1\n");
  repo.write("staged.txt", "1\n");
  repo.git("mv", "old name.txt", "ñandú nuevo.txt");
  repo.git("rm", "-q", "deleted-staged.txt");
  repo.git("rm", "-q", "--cached", "kept.txt");
  repo.git("add", "both.txt", "staged.txt");
  repo.write("both.txt", "2\n");
  repo.write("unstaged.txt", "1\n");
  rmSync(join(repo.path, "deleted.txt"));
  repo.write("folder/new file.txt", "new\n");
  repo.write("ignored.txt", "secret\n");
  repo.write("added.txt", "added\n");
  repo.git("add", "added.txt");
  repo.write("added.txt", "changed again\n");
  repo.write("lost.txt", "1\n");
  repo.git("add", "lost.txt");
  rmSync(join(repo.path, "lost.txt"));

  const body = await getStatus("changes");

  assert.equal(body.branch, "main");
  assert.equal(body.total, 10);
  assert.equal(body.truncated, false);
  assert.equal(new Set(body.files.map(({ version }: any) => version)).size, 10);
  assert.deepEqual(
    Object.fromEntries(withoutVersions(body.files).map(({ path, ...rest }: any) => [path, rest])),
    {
      "both.txt": { status: "modified", blocked: null },
      "staged.txt": { status: "modified", blocked: null },
      "unstaged.txt": { status: "modified", blocked: null },
      "deleted.txt": { status: "deleted", blocked: null },
      "deleted-staged.txt": { status: "deleted", blocked: null },
      "kept.txt": { status: "modified", blocked: null },
      "folder/new file.txt": { status: "untracked", blocked: null },
      "added.txt": { status: "added", blocked: null },
      "ñandú nuevo.txt": { oldPath: "old name.txt", status: "renamed", blocked: null },
      "lost.txt": { status: "deleted", blocked: "only-copy" },
    },
  );
});

test("repos without commits", async () => {
  const repo = new TestRepo(join(root, "no-commits"));
  const { snapshot, ...empty } = await getStatus("no-commits");
  assert.deepEqual(empty, { branch: "main", files: [], total: 0, truncated: false });

  repo.write("a.txt", "a\n");
  repo.git("add", "a.txt");
  repo.write("b.txt", "b\n");

  const body = await getStatus("no-commits");
  // Nothing that the next commit would follow has changed
  assert.equal(body.snapshot, snapshot);
  assert.deepEqual(withoutVersions(body.files), [
    { path: "a.txt", status: "added", blocked: null },
    { path: "b.txt", status: "untracked", blocked: null },
  ]);
});

test("conflicts", async () => {
  const repo = new TestRepo(join(root, "conflict"));
  repo.write("a.txt", "base\n");
  repo.commitAll();
  repo.git("checkout", "-q", "-b", "other");
  repo.write("a.txt", "other\n");
  repo.commitAll();
  repo.git("checkout", "-q", "main");
  repo.write("a.txt", "main\n");
  repo.commitAll();
  assert.throws(() => repo.git("merge", "other"));

  const { files } = await getStatus("conflict");
  assert.deepEqual(withoutVersions(files), [{ path: "a.txt", status: "conflicted", blocked: "conflicts" }]);
});

test("files that can't be committed from the console say why", async () => {
  const repo = new TestRepo(join(root, "blocked"));
  repo.write(".gitattributes", "*.lfs filter=lfs\n*.raw -filter\n");
  repo.write("gone.lfs", "gone\n");
  repo.write("b.txt", "1\n2\n3\n4\n5\n");
  repo.commitAll();
  rmSync(join(repo.path, "gone.lfs"));
  repo.write("new.lfs", "new\n");
  repo.write("new.raw", "new\n");
  writeFileSync(Buffer.concat([Buffer.from(`${repo.path}/a`), Buffer.from([0xf1]), Buffer.from("o.txt")]), "a\n");
  const nested = new TestRepo(join(repo.path, "nested"));
  nested.write("c.txt", "c\n");
  nested.commitAll();
  repo.git("mv", "b.txt", "moved.lfs");
  const added = new TestRepo(join(repo.path, "submodule"));
  added.write("d.txt", "d\n");
  added.commitAll();
  repo.git("add", "submodule");
  renameSync(join(repo.path, ".gitattributes"), join(temp.path, "attributes"));
  renameSync(join(temp.path, "attributes"), join(repo.path, ".gitattributes"));
  repo.write("intended.txt", "x\ny\nz\n");
  repo.write("source.txt", "1\n");

  const { files } = await getStatus("blocked");
  assert.deepEqual(Object.fromEntries(files.map(({ path, blocked }: any) => [path, blocked])), {
    "a\ufffdo.txt": "not-supported",
    "gone.lfs": null,
    "intended.txt": null,
    "moved.lfs": "filtered-file",
    "nested/": "not-supported",
    "new.lfs": "filtered-file",
    "new.raw": null,
    "source.txt": null,
    "submodule": "not-supported",
  });
});

test("a rename made with git add -N is left to the PC", async () => {
  const repo = new TestRepo(join(root, "intent"));
  repo.write("old.txt", "1\n2\n3\n4\n5\n");
  repo.commitAll();
  renameSync(join(repo.path, "old.txt"), join(repo.path, "new.txt"));
  repo.git("add", "-N", "new.txt");

  const { files } = await getStatus("intent");
  assert.deepEqual(withoutVersions(files), [
    { path: "new.txt", oldPath: "old.txt", status: "renamed", blocked: "not-supported" },
  ]);
});

test("long lists are cut and say so", async () => {
  const many = new TestRepo(join(root, "many"));
  for (let i = 0; i < 250; i++) {
    many.write(`${i}.txt`, "");
  }
  const longPaths = new TestRepo(join(root, "long-paths"));
  for (let i = 0; i < 100; i++) {
    longPaths.write(`${"a".repeat(250)}/${"b".repeat(250)}/${"c".repeat(250)}/${"d".repeat(240)}${i}`, "");
  }

  const manyBody = await getStatus("many");
  assert.equal(manyBody.files.length, 200);
  assert.equal(manyBody.total, 250);
  assert.equal(manyBody.truncated, true);

  const longBody = await getStatus("long-paths");
  assert.ok(longBody.files.length < 100);
  assert.ok(JSON.stringify(longBody).length < 66 * 1024);
  assert.equal(longBody.total, 100);
  assert.equal(longBody.truncated, true);
});

test("invalid and unknown repos", async () => {
  for (const repo of ["", "../outside", "/etc", "ABCDEF012345"]) {
    assert.deepEqual(await get("/api/status", { repo }), {
      status: 400,
      body: { message: "repo must be an id from /api/repos" },
    });
  }
  assert.equal((await get("/api/status")).status, 400);
  assert.deepEqual(await get("/api/status", { repo: "0123456789ab" }), {
    status: 404,
    body: { message: "Repo not found" },
  });
});

test("a repo replaced with a symbolic link after the search is not followed", async () => {
  const outside = new TestRepo(join(temp.path, "outside"));
  outside.write("secret.txt", "secret\n");
  const repo = new TestRepo(join(root, "swapped"));
  const id = await getId("swapped");
  renameSync(repo.path, join(temp.path, "swapped-old"));
  symlinkSync(outside.path, repo.path);

  assert.equal((await get("/api/status", { repo: id })).status, 404);
});

test("programs set in the repo are not run and the index is not written", async () => {
  const repo = new TestRepo(join(root, "programs"));
  repo.write(".gitattributes", "*.txt filter=evil.one\n*.md filter=evil=two\n");
  repo.write("a.txt", "a\n");
  repo.write("b.md", "b\n");
  repo.commitAll();

  const markers = ["fsmonitor", "clean", "process"].map((name) => join(temp.path, `ran-${name}`));
  const [fsmonitor, clean, process] = markers.map((marker) => `touch '${marker}'; cat`);
  repo.git("config", "core.fsmonitor", fsmonitor ?? "");
  repo.git("config", "filter.evil.one.clean", clean ?? "");
  repo.git("config", "filter.evil.one.required", "true");
  repo.git("config", "filter.evil=two.process", process ?? "");
  // Same size, so git has to read the files to compare them
  repo.write("a.txt", "b\n");
  repo.write("b.md", "c\n");
  const index = readFileSync(join(repo.path, ".git", "index"));

  const { files } = await getStatus("programs");

  assert.deepEqual(files.map(({ path }: { path: string }) => path), ["a.txt", "b.md"]);
  assert.deepEqual(markers.map((marker) => existsSync(marker)), [false, false, false]);
  assert.deepEqual(readFileSync(join(repo.path, ".git", "index")), index);

  // Without our settings they do run, so the check above means something
  repo.git("status");
  assert.deepEqual(markers.map((marker) => existsSync(marker)), [true, true, true]);
});

test("a slow git is a 504", async () => {
  const id = await getId("changes");
  const slow = await startTestServer([root], new GitRunner(1));
  try {
    assert.deepEqual(await slow.get("/api/status", { repo: id }), {
      status: 504,
      body: { message: "Git took too long to answer" },
    });
  } finally {
    slow.close();
  }
});
