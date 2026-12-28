import assert from "node:assert/strict";
import { createECDH, createHash, createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { type AddressInfo, connect, createServer } from "node:net";

// The network is made up of loopback addresses: 127.0.0.x is in it, and 127.0.1.x is not
export const NETWORK = { address: "127.0.0.1", netmask: "255.255.255.0" };
export const LABEL = "gitaway pair v1 ";

// The console, written apart from the code that is tested
export const sha = (...data: (string | Buffer)[]) => createHash("sha256").update(Buffer.concat(data.map((d) => Buffer.from(d)))).digest();
export const hmac = (key: Buffer, ...data: (string | Buffer)[]) =>
  createHmac("sha256", key).update(Buffer.concat(data.map((d) => Buffer.from(d)))).digest();

export function makeKeys() {
  const ecdh = createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const nonce = randomBytes(16);
  return { ecdh, publicKey, nonce, commitment: sha(`${LABEL}commit`, publicKey, nonce) };
}

export const m1 = (commitment: Buffer) => Buffer.concat([Buffer.from("GTWY\x01\x05", "latin1"), commitment]);

export async function sleep(ms = 50): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getFreePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

export async function getFreeUdpPort(): Promise<number> {
  const socket = createSocket("udp4").bind(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  return port;
}

// A connection whose bytes can be read by their number
export async function open(port: number, from = "127.0.0.2") {
  const socket = connect({ port, host: NETWORK.address, localAddress: from }).on("error", () => {});
  let received = Buffer.alloc(0);
  let isClosed = false;
  socket.on("data", (chunk) => (received = Buffer.concat([received, chunk])));
  socket.on("close", () => (isClosed = true));
  await once(socket, "connect");
  // So that each write is sent on its own
  socket.setNoDelay();

  // The next bytes, or undefined if it is closed before they come
  async function read(length: number): Promise<Buffer | undefined> {
    while (received.length < length && !isClosed) {
      await sleep(5);
    }
    if (received.length < length) {
      return;
    }
    const bytes = received.subarray(0, length);
    received = received.subarray(length);
    return bytes;
  }

  async function closed(): Promise<void> {
    while (!isClosed) {
      await sleep(5);
    }
  }

  return { socket, read, closed, isClosed: () => isClosed, write: (data: Buffer) => socket.write(data) };
}

// Up to M3, after which the console shows its PIN
export async function exchange(port: number, from?: string) {
  const connection = await open(port, from);
  const keys = makeKeys();
  connection.write(m1(keys.commitment));
  const answer = await connection.read(81);
  assert.ok(answer, "no M2");
  const pcPublic = answer.subarray(0, 65);
  const pcNonce = answer.subarray(65);
  assert.equal(pcPublic[0], 4);
  connection.write(Buffer.concat([keys.publicKey, keys.nonce]));

  const transcript = sha(`${LABEL}transcript`, keys.publicKey, keys.nonce, pcPublic, pcNonce);
  const root = hmac(keys.ecdh.computeSecret(pcPublic), `${LABEL}root`, transcript);
  const pin = String(hmac(root, `${LABEL}pin`).readBigUInt64BE() % 1_000_000n).padStart(6, "0");
  await sleep();

  return { ...connection, root, pin, pcPublic, pcNonce };
}

export const wrongPin = (...pins: string[]) => ["000000", "000001", "000002"].find((pin) => !pins.includes(pin))!;

export function query(nonce = randomBytes(16)): Buffer {
  return Buffer.concat([Buffer.from("GTWY\x01\x03", "latin1"), nonce, Buffer.alloc(106)]);
}

// The answer to a query sent from an address, or undefined if none comes
export async function ask(udpPort: number, packet: Buffer, from = "127.0.0.2"): Promise<Buffer | undefined> {
  const socket = createSocket("udp4").bind(0, from);
  await once(socket, "listening");
  const answer = once(socket, "message", { signal: AbortSignal.timeout(150) });
  socket.send(packet, udpPort, "127.0.0.1");
  try {
    return (await answer)[0] as Buffer;
  } catch {
    return undefined;
  } finally {
    socket.close();
  }
}
