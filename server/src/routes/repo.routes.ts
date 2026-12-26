import { Router } from "express";
import type { RepoController } from "#contexts/repos/application/repo.controller.js";

export function repoRoutes(repoController: RepoController) {
  const router = Router();

  // Lambdas so the controller methods keep their `this`
  router.get("/repos", (req, res) => repoController.findAll(req, res));
  router.get("/status", (req, res) => repoController.getStatus(req, res));
  router.get("/diff", (req, res) => repoController.getDiff(req, res));

  return router;
}
