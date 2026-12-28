import { createECDH, createHash, createHmac, randomBytes } from "node:crypto";

// What both sides of a pairing derive. The PIN is not the key: it shows that nobody is in the
// middle of the ECDH between them. The client must do the same. Numbers are big-endian.

export const PAIRING_LABEL = "gitaway pair v1 ";
export const PAIRING_NONCE_BYTES = 16;
// Uncompressed, so it starts with 04
export const PAIRING_PUBLIC_BYTES = 65;
export const PAIRING_SHARED_BYTES = 32;
// Of the commitment and of the MACs
export const PAIRING_HASH_BYTES = 32;
export const PAIRING_NAME_MAX_BYTES = 96;
export const PIN_DIGITS = 6;

export type PairingExchange = {
  shared: Buffer;
  devicePublic: Buffer;
  deviceNonce: Buffer;
  pcPublic: Buffer;
  pcNonce: Buffer;
};

export type PairingSecrets = {
  pin: string;
  // The device key, as config.txt takes it
  key: string;
  getPcMac: (name: string) => Buffer;
  deviceMac: Buffer;
};

function checkLength(value: Buffer, bytes: number, what: string): void {
  if (value.length !== bytes) {
    throw new Error(`The ${what} must have ${bytes} bytes`);
  }
}

// OpenSSL also takes compressed and hybrid points, which the protocol doesn't have
function isPublicKey(value: Buffer): boolean {
  return value.length === PAIRING_PUBLIC_BYTES && value[0] === 0x04;
}

function hash(label: string, ...data: Buffer[]): Buffer {
  return createHash("sha256").update(Buffer.concat([Buffer.from(PAIRING_LABEL + label), ...data])).digest();
}

function mac(key: Buffer, label: string, ...data: Buffer[]): Buffer {
  return createHmac("sha256", key).update(Buffer.concat([Buffer.from(PAIRING_LABEL + label), ...data])).digest();
}

// Sent by the device before it sees anything of the PC, so that it can't choose its key and
// nonce to get a PIN that it wants
export function getCommitment(devicePublic: Buffer, deviceNonce: Buffer): Buffer {
  checkLength(devicePublic, PAIRING_PUBLIC_BYTES, "public key");
  checkLength(deviceNonce, PAIRING_NONCE_BYTES, "nonce");
  return hash("commit", devicePublic, deviceNonce);
}

export function deriveSecrets({ shared, devicePublic, deviceNonce, pcPublic, pcNonce }: PairingExchange): PairingSecrets {
  checkLength(shared, PAIRING_SHARED_BYTES, "shared secret");
  checkLength(devicePublic, PAIRING_PUBLIC_BYTES, "public key");
  checkLength(deviceNonce, PAIRING_NONCE_BYTES, "nonce");
  checkLength(pcPublic, PAIRING_PUBLIC_BYTES, "public key");
  checkLength(pcNonce, PAIRING_NONCE_BYTES, "nonce");

  const transcript = hash("transcript", devicePublic, deviceNonce, pcPublic, pcNonce);
  const root = mac(shared, "root", transcript);
  const pin = mac(root, "pin").readBigUInt64BE() % BigInt(10 ** PIN_DIGITS);

  return {
    pin: pin.toString().padStart(PIN_DIGITS, "0"),
    key: mac(root, "key").toString("hex"),
    getPcMac(name) {
      const bytes = Buffer.from(name);
      if (bytes.length > PAIRING_NAME_MAX_BYTES) {
        throw new Error(`The name must have at most ${PAIRING_NAME_MAX_BYTES} bytes`);
      }
      return mac(root, "pc", Buffer.from([bytes.length]), bytes);
    },
    deviceMac: mac(root, "device"),
  };
}

// The key pair and the nonce of one connection, never to be used in another one. A fixed
// private key is only for the tests.
export function createPairingKeys(privateKey?: Buffer) {
  const ecdh = createECDH("prime256v1");
  if (privateKey) {
    ecdh.setPrivateKey(privateKey);
  } else {
    ecdh.generateKeys();
  }

  return {
    publicKey: ecdh.getPublicKey(),
    nonce: randomBytes(PAIRING_NONCE_BYTES),
    // Returns undefined if what was received is not a point of the curve
    getShared(otherPublic: Buffer): Buffer | undefined {
      if (!isPublicKey(otherPublic)) {
        return;
      }
      try {
        return ecdh.computeSecret(otherPublic);
      } catch {
        return;
      }
    },
  };
}
