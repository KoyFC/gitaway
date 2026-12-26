import { timingSafeEqual } from "node:crypto";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import { InvalidKeyError } from "#contexts/devices/domain/device.errors.js";

export class DeviceAuthenticator {
  constructor(private devices: Device[]) {}

  // Returns the device that owns the key, or throws InvalidKeyError
  authenticate(key: string): Device {
    const hash = Buffer.from(hashDeviceKey(key), "hex");
    const device = this.devices.find(({ keyHash }) => timingSafeEqual(Buffer.from(keyHash, "hex"), hash));
    if (!device) {
      throw new InvalidKeyError();
    }

    return device;
  }
}
