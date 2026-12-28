import { once } from "node:events";
import { createServer } from "node:net";
import { getApiAddress, getPortInUseMessage } from "#utils/api-address.js";

// Run by "npm run dev" before the watcher, which would keep waiting for changes after a
// server that could not take its port

const { host, port } = getApiAddress();
const server = createServer();
try {
  server.listen(port, host);
  await once(server, "listening");
  server.close();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
    throw error;
  }
  console.error(getPortInUseMessage(port));
  process.exitCode = 1;
}
