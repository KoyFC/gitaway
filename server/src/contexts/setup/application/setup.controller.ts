import type { Request, Response } from "express";
import type { SetupService } from "#contexts/setup/application/setup.service.js";

export class SetupController {
  constructor(private setupService: SetupService) {}

  getState(_req: Request, res: Response) {
    res.json(this.setupService.getState());
  }

  async getRepos(_req: Request, res: Response) {
    res.json(await this.setupService.getRepos());
  }

  getCommits(_req: Request, res: Response) {
    res.json(this.setupService.getCommits());
  }
}
