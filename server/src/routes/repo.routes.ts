import { type Request, type Response, Router } from "express";
import type { RepoController } from "#contexts/repos/application/repo.controller.js";
import { HttpError } from "#utils/http-error.js";

// Each request can start several git processes
const MAX_ACTIVE_REQUESTS = 4;

type Handler = (req: Request, res: Response) => Promise<void>;

export function repoRoutes(repoController: RepoController) {
  const router = Router();

  let activeRequests = 0;

  // Counts until git ends, even if the client has already left
  function limit(handler: Handler): Handler {
    return async (req, res) => {
      if (activeRequests >= MAX_ACTIVE_REQUESTS) {
        throw new HttpError(503, "The server is busy, try again in a moment");
      }
      activeRequests++;
      try {
        await handler(req, res);
      } finally {
        activeRequests--;
      }
    };
  }

  // Lambdas so the controller methods keep their `this`
  router.get("/repos", limit((req, res) => repoController.findAll(req, res)));
  router.get("/status", limit((req, res) => repoController.getStatus(req, res)));
  router.get("/diff", limit((req, res) => repoController.getDiff(req, res)));

  return router;
}
