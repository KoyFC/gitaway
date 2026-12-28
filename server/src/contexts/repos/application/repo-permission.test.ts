import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { RepoReadOnlyError } from "#contexts/repos/domain/repo.errors.js";
import { updateDevices } from "#utils/config-watcher.js";
import { createTempDir, TestRepo } from "#utils/test-repo.js";
import { startTestServer } from "#utils/test-server.js";

const temp = createTempDir();
// As the lists have real paths
const base = realpathSync(temp.path);
after(() => temp.remove());

// Each test has its own folder, with a change to commit in each repo
function createRoot(name: string, ...repos: string[]) {
  const root = join(base, name);
  mkdirSync(root);
  const created = repos.map((repo) => createRepo(join(root, repo)));
  return { root, repos: created };
}

function createRepo(path: string): TestRepo {
  const repo = new TestRepo(path);
  repo.write("a.txt", "a\n");
  repo.commitAll();
  repo.write("a.txt", "changed\n");
  return repo;
}

async function start(t: TestContext, root: string, write: boolean | string[]) {
  const server = await startTestServer([root], undefined, { write });
  t.after(() => server.close());

  async function list(): Promise<{ canWrite: boolean; repos: { id: string; name: string; canWrite: boolean }[] }> {
    return (await server.get("/api/repos")).body;
  }

  // What is sent to commit "a.txt"
  async function request(name: string) {
    const repo = (await list()).repos.find((repo) => repo.name === name)!.id;
    const { body } = await server.get("/api/status", { repo });
    return {
      repo,
      snapshot: body.snapshot as string,
      files: [body.files[0].version as string],
      message: "Message",
      operation: randomBytes(16).toString("hex"),
    };
  }

  type Request = Awaited<ReturnType<typeof request>>;
  const preview = ({ repo, snapshot }: Request) => server.get("/api/commit", { repo, snapshot });
  const commit = (body: Request) => server.post("/api/commit", body);
  const cancel = ({ repo, operation }: Request) => server.post("/api/commit/cancel", { repo, operation });

  return { ...server, list, request, preview, commit, cancel };
}

function count(repo: TestRepo): number {
  return Number(repo.git("rev-list", "--count", "HEAD"));
}

function assertReadOnly({ status, body }: { status: number; body: any }): void {
  assert.equal(status, 403);
  assert.deepEqual(body, { message: "This device can't commit in this repo", code: "read-only" });
}

// Signs when "release" is written, so that something can happen in the middle of the commit
function holdSigning(repo: TestRepo) {
  const started = `${repo.path}.started`;
  const release = `${repo.path}.release`;
  const program = `${repo.path}.gpg`;
  writeFileSync(program, `#!/bin/sh
touch '${started}'
while [ ! -e '${release}' ]; do sleep 0.05; done
cat >/dev/null
printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' '' 'fake' '-----END PGP SIGNATURE-----'
printf '[GNUPG:] SIG_CREATED D\\n' >&2
`, { mode: 0o755 });
  repo.git("config", "gpg.program", program);
  repo.git("config", "commit.gpgsign", "true");

  return {
    async waitForStart(): Promise<void> {
      while (!existsSync(started)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    release: () => writeFileSync(release, ""),
  };
}

test("with a list, a device commits in those repos and in no other", async (t) => {
  const { root, repos: [a, b] } = createRoot("listed", "a", "b");
  // Written with a slash at the end, as a person could
  const server = await start(t, root, [`${a!.path}/`]);

  const list = await server.list();
  assert.equal(list.canWrite, true);
  assert.deepEqual(list.repos.map(({ name, canWrite }) => [name, canWrite]), [["a", true], ["b", false]]);
  assert.ok(!JSON.stringify(list).includes(base));

  const other = await server.request("b");
  assertReadOnly(await server.preview(other));
  assertReadOnly(await server.commit(other));
  assertReadOnly(await server.cancel(other));
  assert.equal(count(b!), 1);

  const allowed = await server.request("a");
  assert.equal((await server.preview(allowed)).status, 200);
  assert.equal((await server.commit(allowed)).status, 201);
  assert.equal(count(a!), 2);
});

test("a new repo is not in a list, but true includes it", async (t) => {
  const { root, repos: [a] } = createRoot("new", "a");
  const listed = await start(t, root, [a!.path]);
  const all = await start(t, root, true);
  createRepo(join(root, "added"));

  const canWrite = async (server: typeof listed) => (await server.list()).repos.map((repo) => repo.canWrite);
  assert.deepEqual(await canWrite(listed), [true, false]);
  assert.deepEqual(await canWrite(all), [true, true]);
});

test("the general canWrite needs a repo of the list, and an empty list can only read", async (t) => {
  const { root } = createRoot("general", "a");

  const unknown = await start(t, root, [join(root, "gone")]);
  assert.equal((await unknown.list()).canWrite, false);

  const empty = await start(t, root, []);
  assert.equal((await empty.list()).canWrite, false);
  const { status, body } = await empty.preview(await empty.request("a"));
  assert.equal(status, 403);
  assert.equal(body.code, "read-only");

  const { root: none } = createRoot("no-repos");
  assert.equal((await (await start(t, none, true)).list()).canWrite, true);
});

test("a permission taken away counts for the next request, also for a commit already made", async (t) => {
  const { root, repos: [a, b] } = createRoot("revoked", "a", "b");
  const server = await start(t, root, [a!.path, b!.path]);
  const body = await server.request("b");
  assert.equal((await server.commit(body)).status, 201);

  server.device.write = [a!.path];

  // Sending it again would give the hash
  assertReadOnly(await server.commit(body));
  assertReadOnly(await server.cancel(body));
  assert.equal(count(b!), 2);
});

test("a permission taken away while the commit waits its turn is honoured", async (t) => {
  const { root, repos: [a] } = createRoot("queued", "a");
  const server = await start(t, root, [a!.path]);
  const { repo, ...request } = await server.request("a");

  // Holds the queue of the repo until the permission is gone
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = server.writeQueue.run(repo, () => gate);
  const committing = server.repoWriteService.commit(repo, request, server.device);
  server.device.write = [];
  release();

  await held;
  await assert.rejects(committing, RepoReadOnlyError);
  assert.equal(count(a!), 1);
});

test("a device removed while its commit waits its turn can't commit", async (t) => {
  const { root, repos: [a] } = createRoot("removed", "a");
  const server = await start(t, root, [a!.path]);
  const { repo, ...request } = await server.request("a");

  // Holds the queue of the repo until the permission is gone
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = server.writeQueue.run(repo, () => gate);
  const committing = server.repoWriteService.commit(repo, request, server.device);
  updateDevices([server.device], []);
  release();

  await held;
  await assert.rejects(committing, RepoReadOnlyError);
  assert.equal(count(a!), 1);
});

test("a cancel without permission stops nothing", { timeout: 30_000 }, async (t) => {
  const { root, repos: [a, b] } = createRoot("refused-cancel", "a", "b");
  const server = await start(t, root, [a!.path, b!.path]);
  const signing = holdSigning(b!);
  // So that the fake signer ends even if the test fails
  t.after(signing.release);
  const body = await server.request("b");

  const committing = server.commit(body);
  await signing.waitForStart();
  server.device.write = [a!.path];
  assertReadOnly(await server.cancel(body));
  signing.release();

  assert.equal((await committing).status, 201);
  assert.equal(count(b!), 2);
});

test("with a list, a cancel stops a commit of one of its repos", { timeout: 30_000 }, async (t) => {
  const { root, repos: [a] } = createRoot("allowed-cancel", "a");
  const server = await start(t, root, [a!.path]);
  const signing = holdSigning(a!);
  t.after(signing.release);
  const body = await server.request("a");

  const committing = server.commit(body);
  await signing.waitForStart();
  const cancelled = server.cancel(body);

  assert.equal((await committing).body.code, "cancelled");
  assert.deepEqual(await cancelled, { status: 200, body: { hash: null } });
  assert.equal(count(a!), 1);
});
