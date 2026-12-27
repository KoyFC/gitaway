import type { Express, Request } from "express";
import type { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import type { HistoryController } from "#contexts/repos/application/history.controller.js";
import type { RepoController } from "#contexts/repos/application/repo.controller.js";
import type { RepoWriteController } from "#contexts/repos/application/repo-write.controller.js";
import { requireDevice } from "#middlewares/auth.middleware.js";
import { limitBody } from "#middlewares/body.middleware.js";
import { errorMiddleware } from "#middlewares/error.middleware.js";
import { healthRoutes } from "#routes/health.routes.js";
import { repoRoutes } from "#routes/repo.routes.js";
import { HttpError } from "#utils/http-error.js";

export type Dependencies = {
  authenticator: DeviceAuthenticator;
  // A further check of the device of a key, for the connections that already name one
  isAllowedDevice?: (device: Device, req: Request) => boolean;
  repoController: RepoController;
  repoWriteController: RepoWriteController;
  historyController: HistoryController;
};

export function createApp(app: Express, dependencies: Dependencies) {
  const { authenticator, isAllowedDevice, repoController, repoWriteController, historyController } = dependencies;
  // It would tell anyone which framework this is
  app.disable("x-powered-by");
  app.use(limitBody);

  app.use("/api/health", healthRoutes());

  // Everything below needs a device key, unknown routes included
  app.use(requireDevice(authenticator, undefined, isAllowedDevice));
  app.use("/api", repoRoutes(repoController, repoWriteController, historyController));

  // Without this, Express answers unknown routes with HTML
  app.use(() => {
    throw new HttpError(404, "Route not found");
  });

  app.use(errorMiddleware);

  return app;
}
