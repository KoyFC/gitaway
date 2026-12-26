import type { NextFunction, Request, Response } from "express";
import { HttpError } from "#utils/http-error.js";

// No route reads a body, so there is no reason to receive one
export function rejectBody(req: Request, res: Response, next: NextFunction) {
  const length = req.headers["content-length"];
  if (req.headers["transfer-encoding"] !== undefined || (length !== undefined && Number(length) !== 0)) {
    // Otherwise Node would read the body to reuse the connection
    res.set("Connection", "close");
    throw new HttpError(413, "Requests can't have a body");
  }
  next();
}
