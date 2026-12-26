import type { Express } from "express";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { healthRoutes } from "#routes/health.routes.js";
import { HttpError } from "#utils/http-error.js";

export function createApp(app: Express) {
  app.use("/api/health", healthRoutes());

  // Without this, Express answers unknown routes with HTML
  app.use(() => {
    throw new HttpError(404, "Route not found");
  });

  app.use(errorMiddleware);

  return app;
}
