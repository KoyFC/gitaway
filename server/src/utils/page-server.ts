import { once } from "node:events";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import type { RequestListener } from "node:http";
import { type AddressInfo, createServer as createSocketServer, type Server } from "node:net";
import type { PageAccess } from "#contexts/setup/application/page-access.js";
import { createServer } from "#utils/create-server.js";
import { checkPageFolder, getPageFolder, getSocketPath, OPEN_WITH } from "#utils/page-link.js";

export const PAGE_PORT = 8423;
// The most that the address of a socket can hold on Linux
const MAX_SOCKET_PATH_BYTES = 107;
const MAX_SOCKET_CONNECTIONS = 10;

export type PageServerOptions = {
  port: number;
  runtimeDir: string | undefined;
  app: RequestListener;
  access: PageAccess;
  log?: (message: string) => void;
};

export type PageServer = {
  port: number;
  stop: () => void;
};

// The local page: HTTP only on this PC, and a socket that gives links to whoever can open
// the folder of the user. Returns null, and says why, if it can't be offered. The rest of
// the server goes on without it.
export async function startPageServer(options: PageServerOptions): Promise<PageServer | null> {
  const { runtimeDir, app, access, log = console.log } = options;
  const server = createServer(app);
  try {
    const folder = getPageFolder(runtimeDir);
    // Never GITAWAY_HOST: the page is only for this PC
    server.listen(options.port, "127.0.0.1");
    await once(server, "listening");
    server.on("error", (error) => log(`Local page: ${error.message}`));
    const { port } = server.address() as AddressInfo;

    // Only now that the port is ours, so no other instance is using the socket
    const socketPath = getSocketPath(folder, port);
    const socketServer = await openSocket(folder, socketPath, () => `http://127.0.0.1:${port}/#code=${access.createCode()}`);
    socketServer.on("error", (error) => log(`Local page: ${error.message}`));
    log(`Local page ready on http://127.0.0.1:${port}. Open it ${OPEN_WITH}`);

    let isStopped = false;
    return {
      port,
      stop() {
        // A second time, the path of the socket can be of another instance
        if (isStopped) {
          return;
        }
        isStopped = true;
        // The socket first: once the port is free, the path can be of another instance
        socketServer.close();
        rmSync(socketPath, { force: true });
        server.close();
        server.closeAllConnections();
      },
    };
  } catch (error) {
    server.close();
    const { code, message } = error as NodeJS.ErrnoException;
    log(`No local page: ${code === "EADDRINUSE" ? `port ${options.port} is in use` : message}`);
    return null;
  }
}

async function openSocket(folder: string, path: string, getUrl: () => string): Promise<Server> {
  try {
    mkdirSync(folder, { mode: 0o700 });
    // The umask can change the mode above
    chmodSync(folder, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  checkPageFolder(folder);
  // Node would cut a longer one, and listen somewhere else
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`${path} is too long for a socket. Use a shorter XDG_RUNTIME_DIR`);
  }
  // Left by a server that was ended
  rmSync(path, { force: true });

  const server = createSocketServer((socket) => {
    // Whoever asks can leave before the answer
    socket.on("error", () => {});
    socket.end(`${JSON.stringify({ url: getUrl() })}\n`, () => socket.destroy());
  });
  server.maxConnections = MAX_SOCKET_CONNECTIONS;
  server.listen(path);
  await once(server, "listening");
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }

  return server;
}
