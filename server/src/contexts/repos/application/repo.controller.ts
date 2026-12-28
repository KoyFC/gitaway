import type { Request, Response } from "express";
import { canWriteIn } from "#contexts/devices/domain/device.entity.js";
import type { RepoService } from "#contexts/repos/application/repo.service.js";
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
    res.json(await this.repoService.getStatus(id));
  }

  async getDiff(req: Request, res: Response) {
    const id = parseRepoId(req.query.repo);
    const path = parsePath(req.query.path);
    res.json(await this.repoService.getDiff(id, path));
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
