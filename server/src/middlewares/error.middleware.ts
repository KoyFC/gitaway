import type { NextFunction, Request, Response } from "express";
import { HttpError } from "#utils/http-error.js";

// Errors thrown by us (HttpError) or by Express carry a numeric `status`. Only ours can be
// a 5xx: the message of any other could have details that the client must not see.
function getKnownStatus(err: unknown): number | null {
  if (err instanceof HttpError) {
    return err.status;
  }
  if (typeof err !== "object" || err === null || !("status" in err)) {
    return null;
  }
  const { status } = err;

  if (typeof status === "number" && status >= 400 && status < 500) {
    return status;
  }
  return null;
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  const status = getKnownStatus(err);

  if (status !== null) {
    const message = err instanceof Error ? err.message : "Bad request";
    // Only ours: the codes of other errors mean nothing to the client
    const code = err instanceof HttpError ? err.code : undefined;
    res.status(status).json({ message, ...(code !== undefined && { code }) });
    return;
  }

  // The detail stays in the console; the client never sees it.
  console.error(err instanceof Error ? err.stack : err);
  res.status(500).json({ message: "Internal server error" });
}
