import { Router } from "express";
import type { PageAccess } from "#contexts/setup/application/page-access.js";
import type { SetupController } from "#contexts/setup/application/setup.controller.js";
import { readBody } from "#middlewares/body.middleware.js";
import { requireOwnOrigin, requireSession } from "#middlewares/page.middleware.js";
import { HttpError } from "#utils/http-error.js";
import { OPEN_WITH } from "#utils/page-link.js";

export function pageRoutes(access: PageAccess, setupController: SetupController) {
  const router = Router();

  router.use(requireOwnOrigin);

  // The only one without a session, as it is what opens one
  router.post("/session", readBody, (req, res) => {
    const { code } = req.body as { code?: unknown };
    const token = typeof code === "string" ? access.openSession(code) : null;
    if (token === null) {
      throw new HttpError(401, `This link was already used or is too old. Open the page again ${OPEN_WITH}`);
    }
    res.json({ token });
  });

  // Everything below needs a session, unknown routes included
  router.use(requireSession(access));

  // Lambdas so the controller methods keep their `this`
  router.get("/state", (req, res) => setupController.getState(req, res));
  router.get("/repos", (req, res) => setupController.getRepos(req, res));
  router.get("/commits", (req, res) => setupController.getCommits(req, res));
  router.post("/devices/write", readBody, (req, res) => setupController.setWrite(req, res));
  router.post("/devices/remove", readBody, (req, res) => setupController.removeDevice(req, res));
  router.post("/folders/check", readBody, (req, res) => setupController.checkFolder(req, res));
  router.post("/folders/add", readBody, (req, res) => setupController.addFolder(req, res));
  router.post("/folders/remove", readBody, (req, res) => setupController.removeFolder(req, res));
  router.post("/folders/choose", readBody, (req, res) => setupController.chooseFolder(req, res));
  router.post("/lan", readBody, (req, res) => setupController.setLan(req, res));
  router.post("/pairing/start", readBody, (req, res) => setupController.startPairing(req, res));
  router.post("/pairing/pin", readBody, (req, res) => setupController.enterPin(req, res));
  router.post("/pairing/cancel", readBody, (req, res) => setupController.cancelPairing(req, res));

  return router;
}
