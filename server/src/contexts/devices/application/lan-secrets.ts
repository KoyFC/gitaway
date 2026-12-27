import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Device } from "#contexts/devices/domain/device.entity.js";

// What the server and a device use on the local network, derived from the device key on
// both sides so that nothing new has to be typed. The server only has keyHash, the SHA-256
// of the key, so everything is derived from it. That means that keyHash is enough to pass
// for this server on the local network: whoever reads config.json and is in the network
// could have a device send its key to them. keyHash alone is still not accepted by the API.

const LABEL = "gitaway lan v1 ";
const TAG_BYTES = 16;
const PSK_IDENTITY_REGEX = /^[0-9a-f]{64}$/;

function derive(keyHash: Buffer, label: string, ...data: Buffer[]): Buffer {
  return createHmac("sha256", keyHash).update(Buffer.concat([Buffer.from(LABEL + label), ...data])).digest();
}

export function derivePsk(keyHash: Buffer): Buffer {
  return derive(keyHash, "psk");
}

// The name a device gives in the handshake: a nonce and what only its key makes of it,
// so that it is different in every connection
export function derivePskIdentity(keyHash: Buffer, nonce: Buffer): string {
  return `${nonce.toString("hex")}${derive(keyHash, "identity", nonce).subarray(0, TAG_BYTES).toString("hex")}`;
}

// The PSK for the device with that identity. An unknown one gets a random PSK and goes the
// same way, so that it can't be told apart from a known identity with a wrong PSK.
export function findPsk(devices: Device[], identity: string): { psk: Buffer; device?: Device } {
  const given = Buffer.from(PSK_IDENTITY_REGEX.test(identity) ? identity : "0".repeat(64), "latin1");
  const nonce = Buffer.from(given.toString("latin1", 0, 32), "hex");
  let found: Device | undefined;
  let keyHash: Buffer = randomBytes(32);
  // Every device is tried, so that the time doesn't say which one it was
  for (const device of devices) {
    const candidate = Buffer.from(device.keyHash, "hex");
    if (timingSafeEqual(Buffer.from(derivePskIdentity(candidate, nonce), "latin1"), given)) {
      found = device;
      keyHash = candidate;
    }
  }

  return { psk: derivePsk(keyHash), ...(found && { device: found }) };
}
