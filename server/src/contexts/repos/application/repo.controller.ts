import type { Request, Response } from "express";
import type { RepoService } from "#contexts/repos/application/repo.service.js";

export class RepoController {
  constructor(private repoService: RepoService) {}

  async findAll(_req: Request, res: Response) {
    res.json(await this.repoService.findAll());
  }
}
