import express, { type NextFunction, type Request, type Response } from "express";
import { HttpError } from "#utils/http-error.js";

export const MAX_BODY_BYTES = 32 * 1024;

const parseJson = express.json({ limit: MAX_BODY_BYTES, inflate: false });

// It runs before the key is checked, so it only looks at the headers
export function limitBody(req: Request, res: Response, next: NextFunction) {
  const isChunked = req.headers["transfer-encoding"] !== undefined;
  const length = Number(req.headers["content-length"] ?? 0);
  if (!isChunked && length === 0) {
    next();
    return;
  }

  // Otherwise Node would read the body to reuse the connection, even if the request is
  // rejected later. Only readBody takes this back.
  res.set("Connection", "close");
  if (req.method !== "POST") {
    throw new HttpError(413, "Requests can't have a body");
  }
  if (isChunked) {
    throw new HttpError(413, "Requests can't be sent in chunks");
  }
  if (length > MAX_BODY_BYTES) {
    throw new HttpError(413, "The body is too big");
  }
  next();
}

// For the routes that take a JSON object, after checking who sends it
export function readBody(req: Request, res: Response, next: NextFunction) {
  parseJson(req, res, (error?: unknown) => {
    if (error || typeof req.body !== "object" || req.body === null || Array.isArray(req.body)) {
      // The message of Express has parts of the body, so it is not used
      next(new HttpError(400, "The body must be a JSON object"));
      return;
    }
    res.removeHeader("Connection");
    next();
  });
}
