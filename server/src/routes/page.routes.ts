import { Router } from "express";
import type { PageAccess } from "#contexts/setup/application/page-access.js";
import type { SetupController } from "#contexts/setup/application/setup.controller.js";
import { readBody } from "#middlewares/body.middleware.js";
import { requireOwnOrigin, requireSession } from "#middlewares/page.middleware.js";
import { HttpError } from "#utils/http-error.js";

export function pageRoutes(access: PageAccess, setupController: SetupController) {
  const router = Router();

  router.use(requireOwnOrigin);

  // The only one without a session, as it is what opens one
  router.post("/session", readBody, (req, res) => {
    const { code } = req.body as { code?: unknown };
    const token = typeof code === "string" ? access.openSession(code) : null;
    if (token === null) {
      throw new HttpError(401, "This link was already used or is too old. Open the page again with: npm run page");
    }
    res.json({ token });
  });

  // Everything below needs a session, unknown routes included
  router.use(requireSession(access));

  // Lambdas so the controller methods keep their `this`
  router.get("/state", (req, res) => setupController.getState(req, res));
  router.get("/repos", (req, res) => setupController.getRepos(req, res));
  router.get("/commits", (req, res) => setupController.getCommits(req, res));

  return router;
}
