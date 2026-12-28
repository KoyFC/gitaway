import { Router } from "express";
import type { PageAccess } from "#contexts/setup/application/page-access.js";
import { readBody } from "#middlewares/body.middleware.js";
import { requireOwnOrigin, requireSession } from "#middlewares/page.middleware.js";
import { HttpError } from "#utils/http-error.js";

export function pageRoutes(access: PageAccess, pcName: string) {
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

  router.get("/state", (_req, res) => {
    res.json({ pcName });
  });

  return router;
}
