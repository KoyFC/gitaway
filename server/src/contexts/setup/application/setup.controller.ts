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

  // The changes answer with the new state, so that the page doesn't wait to see it

  async setWrite(req: Request, res: Response) {
    const { revision, id, write } = req.body;
    await this.setupService.setWrite(revision, id, write);
    this.getState(req, res);
  }

  removeDevice(req: Request, res: Response) {
    const { revision, id } = req.body;
    this.setupService.removeDevice(revision, id);
    this.getState(req, res);
  }

  async checkFolder(req: Request, res: Response) {
    res.json(await this.setupService.checkFolder(req.body.path));
  }

  addFolder(req: Request, res: Response) {
    const { revision, path } = req.body;
    this.setupService.addFolder(revision, path);
    this.getState(req, res);
  }

  removeFolder(req: Request, res: Response) {
    const { revision, path } = req.body;
    this.setupService.removeFolder(revision, path);
    this.getState(req, res);
  }

  async chooseFolder(_req: Request, res: Response) {
    const abort = new AbortController();
    // "close" also comes after an answer, when there is no window left to close
    res.on("close", () => {
      if (!res.writableFinished) {
        abort.abort();
      }
    });
    res.json(await this.setupService.chooseFolder(abort.signal));
  }

  setLan(req: Request, res: Response) {
    const { revision, interface: card } = req.body;
    this.setupService.setLan(revision, card);
    this.getState(req, res);
  }
}
