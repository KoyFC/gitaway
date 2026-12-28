import type { Request, Response } from "express";
import type { HistoryService } from "#contexts/repos/application/history.service.js";
import { parsePath, parseRepoId } from "#contexts/repos/application/repo.controller.js";
import { CommitNotFoundError } from "#contexts/repos/domain/repo.errors.js";
import { HttpError } from "#utils/http-error.js";

// Full, with SHA-1 or SHA-256. Nothing else reaches git.
const HASH_REGEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SKIP_REGEX = /^(?:0|[1-9]\d{0,5})$/;
const MAX_SKIP = 100_000;

export class HistoryController {
  constructor(private historyService: HistoryService) {}

  async getHistory(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);
    const skip = parseSkip(req.query.skip);

    const from = req.query.from === undefined ? undefined : parseHash(req.query.from);
    res.json(await this.historyService.getHistory(id, from, skip));
  }

  async getCommit(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);
    res.json(await this.historyService.getCommit(id, parseHash(req.query.commit)));
  }

  async getDiff(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);
    const path = parsePath(req.query.path);
    res.json(await this.historyService.getDiff(id, parseHash(req.query.commit), path));
  }
}

// The same answer as for a commit that doesn't exist
function parseHash(value: unknown): string {
  if (typeof value !== "string" || !HASH_REGEX.test(value)) {
    throw new CommitNotFoundError();
  }
  return value;
}

function parseSkip(value: unknown): number {
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== "string" || !SKIP_REGEX.test(value) || Number(value) > MAX_SKIP) {
    throw new HttpError(400, `skip must be a whole number up to ${MAX_SKIP}`);
  }
  return Number(value);
}
