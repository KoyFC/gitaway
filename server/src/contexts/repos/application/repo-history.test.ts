import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { get as httpGet, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
const root = join(temp.path, "root");
mkdirSync(root);
// Without "write": reading the history doesn't need it
const server = await startTestServer([root]);
const { get, close } = server;
after(() => {
  close();
  temp.remove();
});

function createRepo(name: string, files: Record<string, string> = { "a.txt": "a\n" }): TestRepo {
  const repo = new TestRepo(join(root, name));
  for (const [path, content] of Object.entries(files)) {
    repo.write(path, content);
  }
  if (Object.keys(files).length > 0) {
    repo.commitAll();
  }
  return repo;
}

async function getId(name: string): Promise<string> {
  const { body } = await get("/api/repos");
  return body.repos.find((repo: { name: string }) => repo.name === name).id;
}

// Also checks that nothing of the PC is in the answer
async function read(path: string, name: string, query: Record<string, string> = {}) {
  const response = await get(path, { repo: await getId(name), ...query });
  const text = JSON.stringify(response.body);
  assert.ok(!text.includes(temp.path), text);
  assert.ok(!text.includes("test@example.com"), text);
  return response;
}

async function getHistory(name: string, query: Record<string, string> = {}) {
  const { status, body } = await read("/api/history", name, query);
  assert.equal(status, 200, body.message);
  return body;
}

async function getCommit(name: string, commit: string) {
  const { status, body } = await read("/api/history/commit", name, { commit });
  assert.equal(status, 200, body.message);
  return body;
}

async function getDiff(name: string, commit: string, path: string) {
  const { status, body } = await read("/api/history/diff", name, { commit, path });
  assert.equal(status, 200, `${path}: ${body.message}`);
  return body;
}

function head(repo: TestRepo, ref = "HEAD"): string {
  return repo.git("rev-parse", ref).trimEnd();
}

// Makes commits fast, each on top of the one before
function commitMany(repo: TestRepo, count: number, prefix: string): void {
  for (let i = 0; i < count; i++) {
    repo.git("commit", "-q", "--allow-empty", "-m", `${prefix} ${i}`);
  }
}

// A commit object with these exact bytes as author name and message
function commitBytes(repo: TestRepo, author: Buffer, message: Buffer): void {
  const tree = repo.git("write-tree").trimEnd();
  const object = Buffer.concat([
    Buffer.from(`tree ${tree}\nparent ${head(repo)}\nauthor `),
    author,
    Buffer.from(" <test@example.com> 1700000000 +0000\ncommitter T <test@example.com> 1700000000 +0000\n\n"),
    message,
  ]);
  const args = ["hash-object", "-t", "commit", "-w", "--stdin", "--literally"];
  const hash = execFileSync("git", args, { cwd: repo.path, input: object, encoding: "utf8" }).trimEnd();
  repo.git("update-ref", "HEAD", hash);
}

test("the history is paged from a commit, so new ones don't move it", { timeout: 60_000 }, async () => {
  const repo = createRepo("pages");
  commitMany(repo, 59, "Commit");

  const first = await getHistory("pages");
  assert.equal(first.commits.length, 50);
  assert.equal(first.hasMore, true);
  const newest = first.commits[0];
  assert.equal(newest.hash, head(repo));
  assert.equal(newest.shortHash, repo.git("rev-parse", "--short", "HEAD").trimEnd());
  assert.equal(newest.summary, "Commit 58");
  assert.equal(newest.author, "Test");
  assert.match(newest.date, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.deepEqual(Object.keys(newest).sort(), ["author", "date", "hash", "shortHash", "summary"]);

  commitMany(repo, 3, "Newer");
  const second = await getHistory("pages", { from: newest.hash, skip: "50" });
  assert.equal(second.hasMore, false);
  assert.equal(second.commits.length, 10);
  assert.equal(second.commits[0].summary, "Commit 8");
  assert.equal(second.commits.at(-1).summary, "Test commit");
  assert.deepEqual(await getHistory("pages", { skip: "100000" }), { commits: [], hasMore: false });

  for (const skip of ["-1", "1.5", "100001", "01", "a", ""]) {
    assert.equal((await read("/api/history", "pages", { skip })).status, 400, skip);
  }
});

test("a repo without commits has no history", async () => {
  createRepo("unborn", {});

  assert.deepEqual(await getHistory("unborn"), { commits: [], hasMore: false });
  const { status } = await read("/api/history/commit", "unborn", { commit: "a".repeat(40) });
  assert.equal(status, 404);
});

test("only HEAD and its ancestors can be asked for", { timeout: 30_000 }, async () => {
  const repo = createRepo("reach");
  const first = head(repo);
  repo.git("checkout", "-q", "-b", "other");
  repo.write("a.txt", "secret\n");
  repo.commitAll();
  const other = head(repo);
  repo.git("checkout", "-q", "main");
  repo.write("a.txt", "b\n");
  repo.commitAll();
  repo.git("tag", "-a", "-m", "tag", "v1", first);

  const values = [
    other,
    head(repo, "HEAD^{tree}"),
    head(repo, "HEAD:a.txt"),
    head(repo, "v1"),
    "f".repeat(40),
    "f".repeat(64),
    first.slice(0, 12),
    first.toUpperCase(),
    "HEAD",
    "main",
    "-n1",
    "--all",
    `${first}^`,
    `${first}\n`,
    "",
  ];
  for (const value of values) {
    for (const [path, query] of [
      ["/api/history", { from: value }],
      ["/api/history/commit", { commit: value }],
      ["/api/history/diff", { commit: value, path: "a.txt" }],
    ] as const) {
      const { status, body } = await read(path, "reach", query);
      assert.equal(status, 404, `${path} ${JSON.stringify(value)}`);
      assert.deepEqual(body, { message: "Commit not found" });
    }
  }
  assert.equal((await read("/api/history/commit", "reach")).status, 404);
  assert.equal((await getCommit("reach", first)).summary, "Test commit");
  assert.equal((await getHistory("reach", { from: first })).commits.length, 1);
});

test("a commit with its files, and the diff of each one", { timeout: 30_000 }, async () => {
  const repo = createRepo("kinds", { "old.txt": "1\n2\n3\n4\n5\n", "gone.txt": "bye\n", "mode.sh": "ls\n" });
  const root_ = head(repo);
  repo.git("mv", "old.txt", "new.txt");
  repo.write("new.txt", "1\n2\n3\n4\n6\n");
  rmSync(join(repo.path, "gone.txt"));
  repo.git("update-index", "--chmod=+x", "mode.sh");
  repo.write("bin", "a\0b");
  repo.write("[a]*.txt", "odd\n");
  repo.write("-x", "dash\n");
  repo.write("two\nlines", "n\n");
  repo.write("año.txt", "ñ\n");
  symlinkSync("/etc/passwd", join(repo.path, "link"));
  const nested = new TestRepo(join(repo.path, "nested"));
  nested.write("n", "n\n");
  nested.commitAll();
  repo.git("add", "-A");
  repo.git("update-index", "--chmod=+x", "mode.sh");
  repo.git("commit", "-qm", "Title line\nstill the title\n\nBody\n\n\tindented\r\nlast\n");

  const commit = await getCommit("kinds", head(repo));

  assert.equal(commit.summary, "Title line still the title");
  assert.equal(commit.body, "Body\n\n indented\nlast");
  assert.equal(commit.messageTruncated, false);
  assert.equal(commit.total, 10);
  assert.equal(commit.truncated, false);
  const files = Object.fromEntries(commit.files.map(({ path, ...file }: { path: string }) => [path, file]));
  assert.deepEqual(files["new.txt"], { oldPath: "old.txt", status: "renamed" });
  assert.deepEqual(files["gone.txt"], { status: "deleted" });
  assert.deepEqual(files["mode.sh"], { status: "modified" });
  assert.deepEqual(files["link"], { status: "added" });

  const file = { status: "added", kind: "text", truncated: false };
  assert.deepEqual(await getDiff("kinds", commit.hash, "new.txt"), {
    path: "new.txt",
    oldPath: "old.txt",
    status: "renamed",
    kind: "text",
    patch: "@@ -2,4 +2,4 @@\n 2\n 3\n 4\n-5\n+6\n",
    truncated: false,
  });
  for (const [path, content] of [["[a]*.txt", "odd"], ["-x", "dash"], ["two\nlines", "n"], ["año.txt", "ñ"]] as const) {
    assert.deepEqual(await getDiff("kinds", commit.hash, path), { ...file, path, patch: `@@ -0,0 +1 @@\n+${content}\n` });
  }
  assert.equal((await getDiff("kinds", commit.hash, "gone.txt")).patch, "@@ -1 +0,0 @@\n-bye\n");
  assert.equal((await getDiff("kinds", commit.hash, "mode.sh")).patch, "");
  assert.equal((await getDiff("kinds", commit.hash, "bin")).kind, "binary");
  assert.deepEqual(await getDiff("kinds", commit.hash, "link"), { ...file, path: "link", kind: "symlink", patch: null });
  assert.equal((await getDiff("kinds", commit.hash, "nested")).kind, "submodule");

  for (const path of ["old.txt", "a.txt", "../a", "/etc/passwd", ".git/config", "*", ":(top)new.txt"]) {
    const { status, body } = await read("/api/history/diff", "kinds", { commit: commit.hash, path });
    assert.equal(status, 404, path);
    assert.deepEqual(body, { message: "The commit does not change this file" });
  }
  assert.equal((await read("/api/history/diff", "kinds", { commit: commit.hash })).status, 400);

  // The first commit is compared with nothing
  const first = await getCommit("kinds", root_);
  assert.deepEqual(first.files.map(({ status }: { status: string }) => status), ["added", "added", "added"]);
  assert.equal((await getDiff("kinds", root_, "gone.txt")).patch, "@@ -0,0 +1 @@\n+bye\n");
});

test("the patch of a file doesn't include a folder with its name", { timeout: 30_000 }, async () => {
  const repo = createRepo("folders", { "d/b.txt": "b\n", foo: "1\n2\n3\n4\n5\n" });
  rmSync(join(repo.path, "d"), { recursive: true });
  repo.write("d", "file\n");
  repo.git("mv", "foo", "moved");
  mkdirSync(join(repo.path, "foo"));
  repo.git("mv", "moved", "foo/index.ts");
  repo.write("foo/other.ts", "o\n");
  repo.commitAll();

  assert.equal((await getDiff("folders", head(repo), "d")).patch, "@@ -0,0 +1 @@\n+file\n");
  assert.equal((await getDiff("folders", head(repo), "d/b.txt")).patch, "@@ -1 +0,0 @@\n-b\n");
  const renamed = await getDiff("folders", head(repo), "foo/index.ts");
  assert.equal(renamed.oldPath, "foo");
  assert.equal(renamed.patch, "");
  assert.equal((await getDiff("folders", head(repo), "foo/other.ts")).patch, "@@ -0,0 +1 @@\n+o\n");
});

test("a deleted file is not paired with what took its folder's place", { timeout: 30_000 }, async () => {
  const repo = createRepo("swap", { d: "1\n2\n3\n4\n5\n", e: "1\n2\n3\n4\n5\n6\n" });
  repo.git("rm", "-q", "d");
  mkdirSync(join(repo.path, "d"));
  repo.git("mv", "e", "d/x");
  repo.commitAll();

  assert.equal((await getDiff("swap", head(repo), "d")).patch, "@@ -1,5 +0,0 @@\n-1\n-2\n-3\n-4\n-5\n");
  assert.equal((await getDiff("swap", head(repo), "d/x")).oldPath, "e");
});

test("on a branch without commits, the ones of other branches can't be read", { timeout: 30_000 }, async () => {
  const repo = createRepo("orphan");
  const commit = head(repo);
  repo.git("checkout", "-q", "--orphan", "empty");

  assert.deepEqual(await getHistory("orphan"), { commits: [], hasMore: false });
  for (const [path, query] of [
    ["/api/history", { from: commit }],
    ["/api/history/commit", { commit }],
    ["/api/history/diff", { commit, path: "a.txt" }],
  ] as const) {
    assert.equal((await read(path, "orphan", query)).status, 404, path);
  }
});

test("a merge is compared with its first parent", { timeout: 30_000 }, async () => {
  const repo = createRepo("merge");
  repo.git("checkout", "-q", "-b", "side");
  repo.write("side.txt", "s\n");
  repo.commitAll();
  repo.git("checkout", "-q", "main");
  repo.write("main.txt", "m\n");
  repo.commitAll();
  repo.git("merge", "-q", "--no-ff", "-m", "Merge side", "side");

  const commit = await getCommit("merge", head(repo));

  assert.deepEqual(commit.files, [{ path: "side.txt", status: "added" }]);
  assert.equal((await getCommit("merge", head(repo, "side"))).files.length, 1);
});

test("odd messages and names don't break the answers, and long ones are cut", { timeout: 30_000 }, async () => {
  const repo = createRepo("odd");
  commitBytes(repo, Buffer.from([0x4e, 0xff, 0xfe]), Buffer.from("bad \xff\xc3\t\x1b[31m title\n\nbody\x07 \xf0\x28\n", "latin1"));
  const invalid = head(repo);
  // Said to be in Latin-1, so git converts it
  repo.write("message", Buffer.from("ni\xf1o\n", "latin1"));
  repo.git("-c", "i18n.commitEncoding=ISO-8859-1", "commit", "-q", "--allow-empty", "-F", "message");
  const latin1 = head(repo);
  repo.write("message", `${"é".repeat(300)}\n\n${"😀".repeat(5000)}\n`);
  repo.git("commit", "-q", "--allow-empty", "-F", "message");
  const long = head(repo);
  // Combining marks take no width, so git doesn't cut them
  repo.write("message", `a${"\u0301".repeat(100_000)}\n`);
  repo.git("commit", "-q", "--allow-empty", "-F", "message");
  const marks = head(repo);
  repo.write("message", `${"x".repeat(1024 * 1024)}\n`);
  repo.git("commit", "-q", "--allow-empty", "-F", "message");
  const huge = head(repo);

  const { commits } = await getHistory("odd");

  assert.deepEqual(commits.map(({ hash }: { hash: string }) => hash).slice(0, 5), [huge, marks, long, latin1, invalid]);
  for (const { summary, author } of commits) {
    assert.ok(Array.from(summary as string).length <= 200);
    assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(summary + author));
  }
  assert.equal(commits[3].summary, "niño");
  assert.match(commits[4].summary, /^bad \ufffd+ +\[31m title$/);
  assert.match(commits[4].author, /^N\ufffd+$/);

  assert.match((await getCommit("odd", invalid)).body, /^body  \ufffd/);
  const cut = await getCommit("odd", long);
  assert.equal(cut.messageTruncated, true);
  assert.equal(Array.from(cut.summary + cut.body).length, 4000);
  // Whole characters
  assert.ok(!cut.body.includes("\ufffd"));
  for (const hash of [marks, huge]) {
    const commit = await getCommit("odd", hash);
    assert.equal(commit.messageTruncated, true);
    assert.equal(Array.from(commit.summary).length, 4000);
    assert.ok(Buffer.byteLength(JSON.stringify(commit)) < 16 * 1024);
  }
});

test("a commit with 10,000 files is cut, in bounded time", { timeout: 60_000 }, async () => {
  const repo = createRepo("many");
  for (let i = 0; i < 10_000; i++) {
    repo.write(`${i}.txt`, `${i}\n`);
  }
  repo.commitAll();

  const start = Date.now();
  const commit = await getCommit("many", head(repo));
  assert.equal((await getDiff("many", head(repo), "9999.txt")).patch, "@@ -0,0 +1 @@\n+9999\n");

  assert.ok(Date.now() - start < 10_000);
  assert.equal(commit.total, 10_000);
  assert.equal(commit.files.length, 200);
  assert.equal(commit.truncated, true);
});

test("git settings, replacements and grafts don't change what is shown", { timeout: 30_000 }, async () => {
  const marker = join(temp.path, "ran-program");
  const repo = createRepo("settings", { "a.txt": "a\n" });
  repo.write("a.txt", "b\n");
  repo.commitAll();
  repo.write(".git/info/attributes", "*.txt diff=odd filter=odd\n");
  for (const [key, value] of [
    ["diff.odd.textconv", `touch '${marker}'; cat`],
    ["diff.odd.command", `touch '${marker}'`],
    ["diff.external", `touch '${marker}'`],
    ["filter.odd.clean", `touch '${marker}'; cat`],
    ["filter.odd.smudge", `touch '${marker}'; cat`],
    ["log.showSignature", "true"],
    ["gpg.program", `touch '${marker}'`],
    ["log.date", "raw"],
    ["log.decorate", "full"],
    ["format.pretty", "raw"],
    ["i18n.logOutputEncoding", "UTF-16"],
    ["diff.noprefix", "true"],
    ["color.ui", "always"],
  ] as const) {
    repo.git("config", key, value);
  }
  // A signed commit, so that showing the signature would run gpg
  const tree = repo.git("write-tree").trimEnd();
  const signed = `tree ${tree}\nparent ${head(repo)}\nauthor S <s@x> 1 +0000\ncommitter S <s@x> 1 +0000\n`
    + "gpgsig -----BEGIN PGP SIGNATURE-----\n \n fake\n -----END PGP SIGNATURE-----\n\nSigned\n";
  const hash = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
    cwd: repo.path,
    input: signed,
    encoding: "utf8",
  }).trimEnd();
  repo.git("update-ref", "HEAD", hash);
  const previous = head(repo, "HEAD~1");
  const first = head(repo, "HEAD~2");
  // The one in the middle is replaced by the first one, and HEAD is grafted onto it too
  repo.git("replace", previous, first);
  writeFileSync(join(repo.path, ".git/info/grafts"), `${hash} ${first}\n`);

  const { commits } = await getHistory("settings");

  assert.deepEqual(commits.map(({ hash }: { hash: string }) => hash), [hash, previous, first]);
  assert.equal(commits[0].summary, "Signed");
  assert.match(commits[0].date, /^1970-01-01 \d\d:\d\d$/);
  assert.equal((await getDiff("settings", previous, "a.txt")).patch, "@@ -1 +1 @@\n-a\n+b\n");
  assert.equal(existsSync(marker), false);
});

test("a partial clone is read without asking the remote", { timeout: 30_000 }, async () => {
  const source = new TestRepo(join(temp.path, "source"));
  source.write("a.txt", "1\n2\n3\n4\n5\n");
  source.commitAll();
  source.git("mv", "a.txt", "b.txt");
  source.write("b.txt", "1\n2\n3\n4\n6\n");
  source.commitAll();
  source.git("config", "uploadpack.allowFilter", "true");
  const path = join(root, "partial");
  execFileSync("git", ["clone", "-q", "--no-checkout", "--filter=blob:none", `file://${source.path}`, path]);
  const repo = Object.assign(Object.create(TestRepo.prototype), { path }) as TestRepo;
  // Stands for the connection: git would run it to reach the remote
  const marker = join(temp.path, "asked-remote");
  repo.git("config", "remote.origin.uploadpack", `touch '${marker}'; git-upload-pack`);

  assert.equal((await getHistory("partial")).commits.length, 2);
  const commit = await getCommit("partial", head(repo));
  // Renames can't be paired without the files
  assert.deepEqual(commit.files.map(({ status }: { status: string }) => status), ["deleted", "added"]);
  const { status, body } = await read("/api/history/diff", "partial", { commit: head(repo), path: "b.txt" });
  assert.equal(status, 404);
  assert.deepEqual(body, { message: "The content of this file is not on the PC" });
  assert.equal(existsSync(marker), false);
});

test("the history has an etag, and doesn't wait for the writes", { timeout: 20_000 }, async () => {
  createRepo("cached");
  const id = await getId("cached");
  let finish = () => {};
  const task = server.writeQueue.run(id, () => new Promise<void>((done) => (finish = done)));
  // Not fetch, which asks for no cache when it sends If-None-Match
  const url = `${server.baseUrl}/api/history?repo=${id}`;
  const request = (etag = "") => new Promise<IncomingMessage>((resolve) => {
    httpGet(url, { headers: { Authorization: `Bearer ${server.key}`, "If-None-Match": etag } }, (res) => {
      res.resume().on("end", () => resolve(res));
    });
  });

  const first = await request();
  const again = await request(first.headers.etag);
  finish();
  await task;

  assert.equal(first.statusCode, 200);
  assert.equal(again.statusCode, 304);
});
