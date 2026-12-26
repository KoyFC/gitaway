import type { Request, Response } from "express";
import type { RepoService } from "#contexts/repos/application/repo.service.js";
import { GitTimeoutError, RepoNotFoundError } from "#contexts/repos/domain/repo.errors.js";
import { HttpError } from "#utils/http-error.js";

const REPO_ID_REGEX = /^[0-9a-f]{12}$/;

export class RepoController {
  constructor(private repoService: RepoService) {}

  async findAll(_req: Request, res: Response) {
    res.json(await this.repoService.findAll());
  }

  async getStatus(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);

    try {
      res.json(await this.repoService.getStatus(id));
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

// The only place that knows which HTTP status each service error means.
// Anything else is rethrown, so the error middleware turns it into a 500.
function handleServiceError(error: unknown, res: Response): void {
  if (error instanceof RepoNotFoundError) {
    res.status(404).json({ message: error.message });
    return;
  }
  if (error instanceof GitTimeoutError) {
    res.status(504).json({ message: error.message });
    return;
  }
  throw error;
}
