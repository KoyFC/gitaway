import type { NextFunction, Request, Response } from "express";
import type { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { FailedAttemptLimiter } from "#contexts/devices/application/failed-attempt.limiter.js";
import { canWriteSomewhere, type Device } from "#contexts/devices/domain/device.entity.js";
import { InvalidKeyError } from "#contexts/devices/domain/device.errors.js";
import { getClientAddress } from "#utils/client-address.js";
import { HttpError } from "#utils/http-error.js";

const BEARER_REGEX = /^Bearer +(\S+)$/i;

// Rejects with 401 unless the request has a valid "Authorization: Bearer <key>" header,
// or with 429 after too many failures. A valid key is always accepted, so that someone
// in the same network can't lock the owner out.
export function requireDevice(
  authenticator: DeviceAuthenticator,
  limiter = new FailedAttemptLimiter(),
  isAllowed: (device: Device, req: Request) => boolean = () => true,
) {
  function reject(req: Request, res: Response, message: string): never {
    const waitSeconds = limiter.recordFailure(getClientAddress(req));
    if (waitSeconds > 0) {
      res.set("Retry-After", String(waitSeconds));
      throw new HttpError(429, "Too many failed attempts");
    }
    throw new HttpError(401, message);
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.headers.authorization?.match(BEARER_REGEX)?.[1];
    if (!key) {
      reject(req, res, "Authorization header must be: Bearer <key>");
    }

    try {
      const device = authenticator.authenticate(key);
      if (!isAllowed(device, req)) {
        throw new InvalidKeyError();
      }
      res.locals.device = device;
    } catch (error) {
      if (error instanceof InvalidKeyError) {
        reject(req, res, error.message);
      }
      throw error;
    }

    next();
  };
}

// The device that requireDevice accepted
export function getDevice(res: Response): Device {
  return res.locals.device as Device;
}

export function requireWrite(_req: Request, res: Response, next: NextFunction) {
  // The repo is checked later, as it comes in the body
  if (!canWriteSomewhere(getDevice(res))) {
    throw new HttpError(403, "This device can only read. The README explains how to let it write", "read-only");
  }
  next();
}
