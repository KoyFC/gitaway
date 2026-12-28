import assert from "node:assert/strict";
import { once } from "node:events";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { type AddressInfo, connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { PageAccess } from "#contexts/setup/application/page-access.js";
import { getSocketPath, openPage, requestPageLink } from "#utils/page-link.js";
import { startPageServer } from "#utils/page-server.js";

// Stands in for the runtime folder of the user. Short, as a socket path has a limit.
const base = mkdtempSync(join(tmpdir(), "gw-"));
after(() => rmSync(base, { recursive: true, force: true }));

function createRuntimeDir(name: string): string {
  const path = join(base, name);
  mkdirSync(path);
  return path;
}

const mode = (path: string) => statSync(path).mode & 0o777;

async function start(t: TestContext, runtimeDir: string | undefined, port = 0) {
  const access = new PageAccess();
  const messages: string[] = [];
  const page = await startPageServer({
    port, runtimeDir, access, app: (_req, res) => res.end("page"), log: (message) => messages.push(message),
  });
  t.after(() => page?.stop());
  return { page, access, messages };
}

// An xdg-open that writes down what it was called with
function fakeXdgOpen(t: TestContext, dir: string, exitCode = 0): string {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const calls = join(dir, "calls");
  writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\nexit ${exitCode}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => (process.env.PATH = path));
  return calls;
}

test("the socket gives a new link each time, and only the user can reach it", async (t) => {
  const runtimeDir = createRuntimeDir("links");
  const { page, access } = await start(t, runtimeDir);
  const folder = join(runtimeDir, "gitaway");
  const socketPath = getSocketPath(folder, page!.port);

  const first = await requestPageLink(socketPath, page!.port);
  const second = await requestPageLink(socketPath, page!.port);

  assert.notEqual(first, second);
  const code = new URL(first).hash.slice("#code=".length);
  assert.notEqual(access.openSession(code), null);
  assert.equal(mode(folder), 0o700);
  assert.equal(mode(socketPath), 0o600);
  assert.equal(await (await fetch(`http://127.0.0.1:${page!.port}/`)).text(), "page");

  page!.stop();
  assert.equal(existsSync(socketPath), false);
  await assert.rejects(requestPageLink(socketPath, page!.port), /not running/);
});

test("a client that leaves early does not end the server", async (t) => {
  const runtimeDir = createRuntimeDir("leaves");
  const { page } = await start(t, runtimeDir);
  const socketPath = getSocketPath(join(runtimeDir, "gitaway"), page!.port);

  for (let i = 0; i < 20; i++) {
    const socket = connect(socketPath);
    await once(socket, "connect");
    socket.destroy();
  }

  assert.ok(await requestPageLink(socketPath, page!.port));
});

test("a socket left by a server that was ended is replaced", async (t) => {
  const runtimeDir = createRuntimeDir("stale");
  const { page: first } = await start(t, runtimeDir);
  const port = first!.port;
  first!.stop();
  const socketPath = getSocketPath(join(runtimeDir, "gitaway"), port);
  writeFileSync(socketPath, "");

  const { page } = await start(t, runtimeDir, port);

  assert.ok(page);
  assert.ok(await requestPageLink(socketPath, port));
});

test("with the port in use there is no page, and the socket of the other one stays", async (t) => {
  const runtimeDir = createRuntimeDir("busy");
  const { page: first } = await start(t, runtimeDir);

  const { page, messages } = await start(t, runtimeDir, first!.port);

  assert.equal(page, null);
  assert.deepEqual(messages, [`No local page: port ${first!.port} is in use`]);
  assert.ok(await requestPageLink(getSocketPath(join(runtimeDir, "gitaway"), first!.port), first!.port));
});

test("a folder that others could have touched is not used, nor fixed", async (t) => {
  const open = createRuntimeDir("open");
  mkdirSync(join(open, "gitaway"));
  chmodSync(join(open, "gitaway"), 0o750);
  const linked = createRuntimeDir("linked");
  symlinkSync(createRuntimeDir("target"), join(linked, "gitaway"));
  const file = createRuntimeDir("file");
  writeFileSync(join(file, "gitaway"), "", { mode: 0o600 });
  const calls = fakeXdgOpen(t, createRuntimeDir("folder-calls"));

  for (const runtimeDir of [open, linked, file]) {
    const { page, messages } = await start(t, runtimeDir);

    assert.equal(page, null, runtimeDir);
    assert.match(messages[0]!, /^No local page: .*mode 700/);
    await assert.rejects(openPage({ runtimeDir, port: 8423, isTty: true }), /mode 700/);
  }
  assert.equal(mode(join(open, "gitaway")), 0o750);
  assert.ok(lstatSync(join(linked, "gitaway")).isSymbolicLink());
  assert.equal(existsSync(calls), false);
});

test("without a runtime folder, or with one too long, there is no page", async (t) => {
  const long = createRuntimeDir("x".repeat(100));

  for (const [runtimeDir, expected] of [
    [undefined, /XDG_RUNTIME_DIR is not set/],
    ["", /XDG_RUNTIME_DIR is not set/],
    ["relative", /XDG_RUNTIME_DIR is not set/],
    [long, /too long for a socket/],
  ] as const) {
    const { page, messages } = await start(t, runtimeDir);

    assert.equal(page, null);
    assert.match(messages[0]!, expected);
  }
});

test("opening gives the browser a private file, never the link", async (t) => {
  const runtimeDir = createRuntimeDir("opening");
  const calls = fakeXdgOpen(t, createRuntimeDir("opening-calls"));
  const { page, access } = await start(t, runtimeDir);
  const file = join(runtimeDir, "gitaway", "open.html");
  // Left there to make the link be written somewhere else
  const target = join(base, "planted");
  writeFileSync(target, "untouched");
  symlinkSync(target, file);
  const messages: string[] = [];
  const options = { runtimeDir, port: page!.port, log: (message: string) => messages.push(message) };

  await openPage({ ...options, isTty: false });

  assert.equal(readFileSync(target, "utf8"), "untouched");
  assert.ok(lstatSync(file).isFile());
  assert.equal(mode(file), 0o600);
  assert.equal(readFileSync(calls, "utf8"), `${file}\n`);
  assert.deepEqual(messages, ["Opening the page in your browser"]);
  const url = /url=([^"]+)"/.exec(readFileSync(file, "utf8"))![1]!;
  assert.notEqual(access.openSession(new URL(url).hash.slice("#code=".length)), null);

  // In a terminal, the link is printed too
  messages.length = 0;
  await openPage({ ...options, isTty: true });
  assert.match(messages[0]!, new RegExp(`http://127\\.0\\.0\\.1:${page!.port}/#code=`));
});

test("a browser that can't be opened leaves the file to open by hand", async (t) => {
  const runtimeDir = createRuntimeDir("broken");
  fakeXdgOpen(t, createRuntimeDir("broken-calls"), 3);
  const { page } = await start(t, runtimeDir);
  const messages: string[] = [];

  await openPage({ runtimeDir, port: page!.port, isTty: false, log: (message) => messages.push(message) });

  assert.deepEqual(messages, [`Can't run xdg-open. Open this file in your browser: ${join(runtimeDir, "gitaway", "open.html")}`]);
});

test("without a server, opening says how to start it", async () => {
  const runtimeDir = createRuntimeDir("stopped");

  await assert.rejects(openPage({ runtimeDir, port: 8423, isTty: true }), /not running.*npm run dev/);
  mkdirSync(join(runtimeDir, "gitaway"), { mode: 0o700 });
  await assert.rejects(openPage({ runtimeDir, port: 8423, isTty: true }), /not running/);
});

test("only a link of the page is accepted from the socket", async (t) => {
  const socketPath = join(createRuntimeDir("fake"), "s");
  let answer = "";
  const server = createTcpServer((socket) => socket.end(answer)).listen(socketPath);
  await once(server, "listening");
  t.after(() => server.close());

  for (const text of [
    "", "hello\n", '{"url":"http://evil.example/#code=a"}\n', '{"url":"http://127.0.0.1:1/#code=a"}\n',
    '{"url":"http://127.0.0.1:8423/#code=a\\"><script>"}\n', "x".repeat(5_000),
  ]) {
    answer = text;
    await assert.rejects(requestPageLink(socketPath, 8423), /not a link|too long/, text.slice(0, 40));
  }
});
