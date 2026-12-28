import type { NextFunction, Request, Response } from "express";
import {
  CommitNotFoundError,
  ContentNotLocalError,
  FileNotChangedError,
  FileNotInCommitError,
  GitTimeoutError,
  RepoNotFoundError,
  RepoReadOnlyError,
  RepoWriteError,
  UnsupportedFileNameError,
} from "#contexts/repos/domain/repo.errors.js";

const STATUSES = [
  [RepoNotFoundError, 404],
  [FileNotChangedError, 404],
  [CommitNotFoundError, 404],
  [FileNotInCommitError, 404],
  [ContentNotLocalError, 404],
  [UnsupportedFileNameError, 400],
  [GitTimeoutError, 504],
] as const;

// The only place that knows which HTTP status each service error means.
// Anything else is passed on, so the error middleware turns it into a 500.
export function repoErrorMiddleware(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (err instanceof RepoWriteError) {
    res.status(409).json({ message: err.message, code: err.code });
    return;
  }
  if (err instanceof RepoReadOnlyError) {
    res.status(403).json({ message: err.message, code: "read-only" });
    return;
  }
  const known = STATUSES.find(([type]) => err instanceof type);
  if (known) {
    res.status(known[1]).json({ message: (err as Error).message });
    return;
  }
  next(err);
}
