import type { Request, Response } from "express";
import { canWriteIn } from "#contexts/devices/domain/device.entity.js";
import type { RepoService } from "#contexts/repos/application/repo.service.js";
import {
  CommitNotFoundError,
  ContentNotLocalError,
  FileNotChangedError,
  FileNotInCommitError,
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
    const device = getDevice(res);
    const list = await this.repoService.findAll((path) => canWriteIn(device, path));
    // In any repo. With true, also before there is one.
    const canWrite = device.write === true || list.repos.some((repo) => repo.canWrite);
    res.json({ ...list, canWrite });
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

    try {
      res.json(await this.repoService.getDiff(id, path));
    } catch (error) {
      handleServiceError(error, res);
    }
  }
}

export function parseRepoId(value: unknown): string {
  if (typeof value !== "string" || !REPO_ID_REGEX.test(value)) {
    throw new HttpError(400, "repo must be an id from /api/repos");
  }
  return value;
}

export function parsePath(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    throw new HttpError(400, "path must be a path from /api/status");
  }
  return value;
}

// The only place that knows which HTTP status each service error means.
// Anything else is rethrown, so the error middleware turns it into a 500.
export function handleServiceError(error: unknown, res: Response): void {
  const isMissing = [RepoNotFoundError, FileNotChangedError, CommitNotFoundError, FileNotInCommitError, ContentNotLocalError]
    .some((type) => error instanceof type);
  if (isMissing && error instanceof Error) {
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
