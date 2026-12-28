import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The script, as "npm run dev" runs it
function checkPort(port: number): Promise<{ code: number | null; errors: string }> {
  const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "src/utils/check-port.ts"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: { ...process.env, GITAWAY_HOST: "127.0.0.1", GITAWAY_PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, errors })));
}

test("a port in use is said, and ends with an error", { timeout: 20_000 }, async (t) => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;

  assert.deepEqual(await checkPort(port), {
    code: 1,
    errors: `Port ${port} is in use. If gitaway runs as a service, stop it with: systemctl --user stop gitaway\n`,
  });

  server.close();
  await once(server, "close");
  assert.deepEqual(await checkPort(port), { code: 0, errors: "" });
});
