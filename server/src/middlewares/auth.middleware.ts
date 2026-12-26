import type { NextFunction, Request, Response } from "express";
import type { DeviceAuthenticator } from "#contexts/devices/application/device.authenticator.js";
import { InvalidKeyError } from "#contexts/devices/domain/device.errors.js";
import { HttpError } from "#utils/http-error.js";

const BEARER_REGEX = /^Bearer +(\S+)$/i;

// Rejects with 401 unless the request has a valid "Authorization: Bearer <key>" header
export function requireDevice(authenticator: DeviceAuthenticator) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const key = req.headers.authorization?.match(BEARER_REGEX)?.[1];
    if (!key) {
      throw new HttpError(401, "Authorization header must be: Bearer <key>");
    }

    try {
      authenticator.authenticate(key);
    } catch (error) {
      if (error instanceof InvalidKeyError) {
        throw new HttpError(401, error.message);
      }
      throw error;
    }

    next();
  };
}
