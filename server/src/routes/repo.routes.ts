import { type Request, type Response, Router } from "express";
import type { HistoryController } from "#contexts/repos/application/history.controller.js";
import { repoErrorMiddleware } from "#contexts/repos/application/repo-error.middleware.js";
import type { RepoController } from "#contexts/repos/application/repo.controller.js";
import type { RepoWriteController } from "#contexts/repos/application/repo-write.controller.js";
import { requireWrite } from "#middlewares/auth.middleware.js";
import { readBody } from "#middlewares/body.middleware.js";
import { HttpError } from "#utils/http-error.js";

// Each request can start several git processes
const MAX_ACTIVE_REQUESTS = 4;

type Handler = (req: Request, res: Response) => Promise<void>;

export function repoRoutes(
  repoController: RepoController,
  repoWriteController: RepoWriteController,
  historyController: HistoryController,
) {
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
  router.get("/history", limit((req, res) => historyController.getHistory(req, res)));
  router.get("/history/commit", limit((req, res) => historyController.getCommit(req, res)));
  router.get("/history/diff", limit((req, res) => historyController.getDiff(req, res)));
  // The body is only read from a device that can write
  router.get("/commit", requireWrite, limit((req, res) => repoWriteController.previewCommit(req, res)));
  router.post("/commit", requireWrite, readBody, limit((req, res) => repoWriteController.commit(req, res)));
  // Without the limit, so that it can always answer
  router.post("/commit/cancel", requireWrite, readBody, (req, res) => repoWriteController.cancelCommit(req, res));

  router.use(repoErrorMiddleware);

  return router;
}
