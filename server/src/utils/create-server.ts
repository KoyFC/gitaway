import { createServer as createHttpServer, type RequestListener, type Server } from "node:http";

// Limits for whoever connects without a key. The defaults of Node are of minutes.
const TIMEOUTS = {
  headersTimeout: 10_000,
  requestTimeout: 15_000,
  // How often the two above are checked
  connectionsCheckingInterval: 5_000,
};
// A path can have 4096 bytes, which are 12 KiB once encoded in the URL
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_CONNECTIONS = 50;
// Longer than the slowest reload of the 3DS, so that it can reuse its connection
const KEEP_ALIVE_TIMEOUT_MS = 75_000;

export function createServer(listener: RequestListener, timeouts = TIMEOUTS): Server {
  const server = createHttpServer(
    {
      ...timeouts,
      maxHeaderSize: MAX_HEADER_BYTES,
      keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
    },
    listener,
  );
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}
