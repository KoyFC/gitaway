import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import express, { type Request, type Response } from "express";
import { PageAccess } from "#contexts/setup/application/page-access.js";
import type { SetupController } from "#contexts/setup/application/setup.controller.js";
import { MAX_BODY_BYTES } from "#middlewares/body.middleware.js";
import { pageRoutes } from "#routes/page.routes.js";
import { createPageApp } from "#utils/create-page-app.js";
import { createServer } from "#utils/create-server.js";
import { sendRaw, startTestServer } from "#utils/test-server.js";

// The files of the page are made up, so that the tests don't need a build
const folder = mkdtempSync(join(tmpdir(), "gitaway-page-"));
writeFileSync(join(folder, "index.html"), "<p>page</p>");
writeFileSync(join(folder, "style.css"), "p {}");
writeFileSync(join(folder, "main.js"), "// code");

const access = new PageAccess();
// What the routes show has its own tests
const answer = (_req: Request, res: Response) => void res.json({});
const controller = { getState: answer, getRepos: answer, getCommits: answer } as unknown as SetupController;

async function listen(pageFolder: string) {
  const app = createPageApp(express(), { folder: pageFolder, routes: pageRoutes(access, controller) });
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  after(() => {
    server.close();
    server.closeAllConnections();
  });
  return (server.address() as AddressInfo).port;
}

const port = await listen(folder);
after(() => rmSync(folder, { recursive: true, force: true }));
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

// Unlike fetch, it sends the headers as they are given
function send(method: string, path: string, headers: Record<string, string> = {}, body = "", to = port): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: to, method, path, agent: false, headers: {
      ...(body && { "Content-Length": String(Buffer.byteLength(body)) }),
      ...headers,
    } }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function postCode(code: unknown, headers: Record<string, string> = { Origin: origin }) {
  return send("POST", "/page/api/session", { "Content-Type": "application/json", ...headers }, JSON.stringify({ code }));
}

async function openSession(): Promise<string> {
  return JSON.parse((await postCode(access.createCode())).body).token;
}

function assertSecurityHeaders({ headers }: Answer): void {
  assert.equal(headers["content-security-policy"], "default-src 'none'; script-src 'self'; style-src 'self'; "
    + "connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["cross-origin-opener-policy"], "same-origin");
  assert.equal(headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["access-control-allow-origin"], undefined);
  assert.equal(headers["x-powered-by"], undefined);
  assert.equal(headers["set-cookie"], undefined);
}

test("the files of the page need no session, also when they come from a local file", async () => {
  for (const [path, type, body] of [
    ["/", "text/html", "<p>page</p>"],
    ["/style.css", "text/css", "p {}"],
    ["/main.js", "text/javascript", "// code"],
  ] as const) {
    const answer = await send("GET", path, { "Sec-Fetch-Site": "cross-site" });

    assert.equal(answer.status, 200, path);
    assert.equal(answer.body, body);
    assert.ok(answer.headers["content-type"]!.startsWith(type), answer.headers["content-type"]);
    assertSecurityHeaders(answer);
  }
});

test("nothing else of the folder is served", async () => {
  writeFileSync(join(folder, "secret.txt"), "secret");

  for (const path of ["/secret.txt", "/index.html", "/../package.json", "/%2e%2e/package.json"]) {
    const answer = await send("GET", path);

    assert.equal(answer.status, 404, path);
    assert.equal(answer.body, '{"message":"Route not found"}');
    assertSecurityHeaders(answer);
  }
});

test("a page that is not built says so, without its path", async (t) => {
  t.mock.method(console, "warn", () => {});
  const empty = await listen(join(folder, "not-there"));

  const answer = await send("GET", "/", { Host: `127.0.0.1:${empty}` }, "", empty);

  assert.equal(answer.status, 404);
  assert.equal(answer.body, '{"message":"The page is not built. Run: npm run build:page"}');
});

test("only the address of this PC and its port are accepted", async () => {
  for (const other of [`localhost:${port}`, `evil.example:${port}`, `127.0.0.1:${port + 1}`, "127.0.0.1"]) {
    for (const path of ["/", "/page/api/state"]) {
      const answer = await send("GET", path, { Host: other });

      assert.equal(answer.status, 403, `${other} ${path}`);
      assert.equal(answer.headers.connection, "close");
      assertSecurityHeaders(answer);
    }
    assert.equal((await postCode("x", { Host: other, Origin: origin })).status, 403);
  }
  // HTTP/1.0 can come without it
  assert.match(await sendRaw(origin, "GET / HTTP/1.0\r\n\r\n"), /^HTTP\/1\.1 403 /);
});

test("only GET and POST are answered", async () => {
  for (const method of ["HEAD", "OPTIONS", "PUT", "DELETE", "PATCH"]) {
    for (const path of ["/", "/page/api/session", "/page/api/state"]) {
      const answer = await send(method, path, { Origin: origin });

      assert.equal(answer.status, 405, `${method} ${path}`);
      assertSecurityHeaders(answer);
    }
  }
});

test("another website can't use the API of the page", async () => {
  const code = access.createCode();
  const token = await openSession();
  const refused: Record<string, string>[] = [
    { Origin: `http://127.0.0.1:${port + 1}` },
    { Origin: `http://localhost:${port}` },
    { Origin: `https://${host}` },
    { Origin: "null" },
    { Origin: origin, "Sec-Fetch-Site": "cross-site" },
    { Origin: origin, "Sec-Fetch-Site": "same-site" },
    { Origin: origin, "Sec-Fetch-Site": "none" },
  ];
  for (const headers of refused) {
    assert.equal((await postCode(code, headers)).status, 403, JSON.stringify(headers));
    const answer = await send("GET", "/page/api/state", { Authorization: `Bearer ${token}`, ...headers });
    assert.equal(answer.status, 403, JSON.stringify(headers));
    assertSecurityHeaders(answer);
  }
  // A POST needs it, and a GET of the own page doesn't send it
  assert.equal((await postCode(code, {})).status, 403);
  assert.equal((await send("GET", "/page/api/state", { Authorization: `Bearer ${token}` })).status, 200);
  // None of the refused ones used the code
  assert.equal((await postCode(code, { Origin: origin, "Sec-Fetch-Site": "same-origin" })).status, 200);
});

test("a code works once", async () => {
  const code = access.createCode();
  const first = await postCode(code);
  assert.equal(first.status, 200);
  assertSecurityHeaders(first);

  for (const other of [code, "invented", 7, undefined, ["x"]]) {
    const answer = await postCode(other);

    assert.equal(answer.status, 401, String(other));
    assert.ok(!answer.body.includes(code));
    assertSecurityHeaders(answer);
  }
});

test("without a session, every other request is refused, unknown ones too", async () => {
  const token = await openSession();
  const requests = [
    ["GET", "/page/api/state"], ["GET", "/page/api/repos"], ["GET", "/page/api/commits"], ["GET", "/page/api/session"], ["GET", "/page/api"], ["GET", "/page/api/unknown"],
    ["GET", "/PAGE/API/STATE"], ["GET", "/page/api/state/"], ["POST", "/page/api/state"], ["POST", "/page/api/unknown"],
  ] as const;
  const wrong: Record<string, string>[] = [
    {}, { Authorization: "Bearer invented" }, { Authorization: `Basic ${token}` }, { Cookie: `session=${token}` },
    { Authorization: `Bearer ${access.createCode()}` },
  ];
  for (const [method, path] of requests) {
    for (const headers of wrong) {
      const answer = await send(method, path, { Origin: origin, ...headers });

      assert.equal(answer.status, 401, `${method} ${path} ${JSON.stringify(headers)}`);
      assertSecurityHeaders(answer);
    }
  }

  const unknown = await send("GET", "/page/api/unknown", { Authorization: `Bearer ${token}` });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body, '{"message":"Route not found"}');
});

test("bodies are limited, also with the security headers", async () => {
  const big = await send("POST", "/page/api/session", { Origin: origin }, "x".repeat(MAX_BODY_BYTES + 1));
  const withGet = await send("GET", "/", {}, "x");

  for (const answer of [big, withGet]) {
    assert.equal(answer.status, 413);
    assertSecurityHeaders(answer);
  }
});

test("neither the code nor the session reaches the console", async (t) => {
  let printed = "";
  for (const method of ["log", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => (printed += args.join(" ")));
  }
  const code = access.createCode();

  const { token } = JSON.parse((await postCode(code)).body);
  await postCode(code);
  await send("GET", "/page/api/unknown", { Authorization: `Bearer ${token}` });
  await send("POST", "/page/api/session", { Origin: origin, "Content-Type": "application/json" }, `{"code":"${code}"`);

  assert.ok(!printed.includes(code) && !printed.includes(token), printed);
});

test("the page and the API don't share routes, keys or sessions", async (t) => {
  const api = await startTestServer([folder]);
  t.after(() => api.close());
  const token = await openSession();

  for (const path of ["/", "/main.js", "/page/api/state", "/page/api/repos", "/page/api/commits", "/page/api/session"]) {
    assert.equal((await fetch(`${api.baseUrl}${path}`)).status, 401, path);
    assert.equal((await api.get(path)).status, 404, path);
  }
  const withSession = await fetch(`${api.baseUrl}/api/repos`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(withSession.status, 401);

  const withKey = { Authorization: `Bearer ${api.key}` };
  assert.equal((await send("GET", "/page/api/state", withKey)).status, 401);
  assert.equal((await postCode(api.key)).status, 401);
  for (const path of ["/api/health", "/api/repos"]) {
    assert.equal((await send("GET", path, withKey)).status, 404, path);
  }
});
