import type { Request, Response } from "express";
import type { RepoService } from "#contexts/repos/application/repo.service.js";
import {
  FileNotChangedError,
  GitTimeoutError,
  RepoNotFoundError,
  UnsupportedFileNameError,
} from "#contexts/repos/domain/repo.errors.js";
import { getDevice } from "#middlewares/auth.middleware.js";
import { HttpError } from "#utils/http-error.js";

const REPO_ID_REGEX = /^[0-9a-f]{12}$/;

export class RepoController {
  constructor(private repoService: RepoService) {}

  async findAll(_req: Request, res: Response) {
    const canWrite = getDevice(res).write === true;
    res.json({ ...(await this.repoService.findAll()), canWrite });
  }

  async getStatus(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);

    try {
      res.json(await this.repoService.getStatus(id));
    } catch (error) {
      handleServiceError(error, res);
    }
  }

  async getDiff(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);
    const path = parsePath(req.query.path);
    const staged = parseStaged(req.query.staged);

    try {
      res.json(await this.repoService.getDiff(id, path, staged));
    } catch (error) {
      handleServiceError(error, res);
    }
  }
}

function parseRepoId(value: unknown): string {
  if (typeof value !== "string" || !REPO_ID_REGEX.test(value)) {
    throw new HttpError(400, "repo must be an id from /api/repos");
  }
  return value;
}

function parsePath(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new HttpError(400, "path must be a path from /api/status");
  }
  return value;
}

function parseStaged(value: unknown): boolean {
  if (value !== undefined && value !== "true" && value !== "false") {
    throw new HttpError(400, 'staged must be "true" or "false"');
  }
  return value === "true";
}

// The only place that knows which HTTP status each service error means.
// Anything else is rethrown, so the error middleware turns it into a 500.
function handleServiceError(error: unknown, res: Response): void {
  if (error instanceof RepoNotFoundError || error instanceof FileNotChangedError) {
    res.status(404).json({ message: error.message });
    return;
  }
  if (error instanceof UnsupportedFileNameError) {
    res.status(400).json({ message: error.message });
    return;
  }
  if (error instanceof GitTimeoutError) {
    res.status(504).json({ message: error.message });
    return;
  }
  throw error;
}
