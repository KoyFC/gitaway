import type { NextFunction, Request, Response } from "express";
import type { PageAccess } from "#contexts/setup/application/page-access.js";
import { HttpError } from "#utils/http-error.js";
import { OPEN_WITH } from "#utils/page-link.js";

// What protects the local page. The Host and Origin checks only stop other websites, as
// any other client writes what it wants in them: the data is protected by the session.

const HEADERS = {
  // Nothing from outside, and nothing inline
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
    + "img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};
const BEARER_REGEX = /^Bearer +(\S+)$/i;

export function pageHeaders(_req: Request, res: Response, next: NextFunction) {
  res.set(HEADERS);
  next();
}

// The port where the request arrived
function getOwnHost(req: Request): string {
  return `127.0.0.1:${req.socket.localPort}`;
}

// Closes the connection, so that a body that was not asked for is not read
function refuse(res: Response, status: number, message: string): never {
  res.set("Connection", "close");
  throw new HttpError(status, message);
}

// A website can point its own name to 127.0.0.1, so only the address is accepted
export function requireOwnHost(req: Request, res: Response, next: NextFunction) {
  if (req.headers.host !== getOwnHost(req)) {
    refuse(res, 403, "Open the page with its address on this PC");
  }
  next();
}

// HEAD too, which Express would answer as a GET
export function allowGetAndPost(req: Request, res: Response, next: NextFunction) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.set("Allow", "GET, POST");
    refuse(res, 405, "Method not allowed");
  }
  next();
}

// Not for the static files: the page arrives from a local file, which is another site
export function requireOwnOrigin(req: Request, res: Response, next: NextFunction) {
  const { origin } = req.headers;
  const site = req.headers["sec-fetch-site"];
  // Browsers always send Origin with a POST
  const isOwnOrigin = origin === undefined ? req.method !== "POST" : origin === `http://${getOwnHost(req)}`;
  if (!isOwnOrigin || (site !== undefined && site !== "same-origin")) {
    refuse(res, 403, "Only the page itself can ask for this");
  }
  next();
}

export function requireSession(access: PageAccess) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.match(BEARER_REGEX)?.[1];
    if (!token || !access.isSession(token)) {
      throw new HttpError(401, `The session is over. Open the page again ${OPEN_WITH}`);
    }
    next();
  };
}
