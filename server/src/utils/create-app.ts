import type { Express } from "express";
import type { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { requireDevice } from "#middlewares/auth.middleware.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { healthRoutes } from "#routes/health.routes.js";
import { HttpError } from "#utils/http-error.js";

type Dependencies = {
  authenticator: DeviceAuthenticator;
};

export function createApp(app: Express, { authenticator }: Dependencies) {
  app.use("/api/health", healthRoutes());

  // Everything below needs a device key, unknown routes included
  app.use(requireDevice(authenticator));

  // Without this, Express answers unknown routes with HTML
  app.use(() => {
    throw new HttpError(404, "Route not found");
  });

  app.use(errorMiddleware);

  return app;
}
