import { timingSafeEqual } from "node:crypto";
import { createServer, type Socket } from "node:net";
import {
  createPairingKeys, deriveSecrets, getCommitment, PAIRING_HASH_BYTES, PAIRING_NAME_MAX_BYTES, PAIRING_NONCE_BYTES,
  PAIRING_PUBLIC_BYTES, type PairingSecrets,
} from "#contexts/devices/application/pairing.js";
import { openDiscovery, type Source } from "#utils/discovery.js";
import { isHostOf, type Network } from "#utils/network.js";
import { RateLimiter } from "#utils/rate-limiter.js";

// The PC side of pairing with a PIN. It is only open while a pairing goes on, from
// "npm run pair" or from the local page.
//
//   query:  "GTWY" 01 03 | nonce (16) | zeros                                      128 bytes, UDP
//   answer: "GTWY" 01 04 | TCP port (2) | nonce (16) | length (1) | name (≤ 96)    UDP
//   M1:     "GTWY" 01 05 | commitment (32)      from the console, over TCP like the rest
//   M2:     public key (65) | nonce (16)        from the PC
//   M3:     public key (65) | nonce (16)        from the console
//   M4:     length (1) | name | MAC (32)        from the PC, once its user has typed the PIN
//   M5:     MAC (32)                            from the console, once it has saved the key

export const PAIR_PORT = 8422;
export const PAIR_LIMITS = {
  // Open at the same time
  sessions: 4,
  sessionsPerSource: 2,
  // Those that got M2 in the whole run, as each of them is one chance at the PIN
  sessionsPerRun: 20,
  wrongPins: 3,
  // From the connection until M3
  exchangeTimeoutMs: 10_000,
  // From the start until the right PIN
  pinTimeoutMs: 180_000,
  // From the right PIN until M5
  saveTimeoutMs: 120_000,
  newConnectionsPerSecond: { perSource: 10, total: 50 },
  queriesPerSecond: { perSource: 20, total: 50 },
  // Those that already had an answer, so that a repeated query gets none
  rememberedNonces: 4096,
};

const QUERY_HEADER = Buffer.from("GTWY\x01\x03", "latin1");
const QUERY_BYTES = 128;
const ANSWER_HEADER = Buffer.from("GTWY\x01\x04", "latin1");
const M1_HEADER = Buffer.from("GTWY\x01\x05", "latin1");
const M1_BYTES = M1_HEADER.length + PAIRING_HASH_BYTES;
const M3_BYTES = PAIRING_PUBLIC_BYTES + PAIRING_NONCE_BYTES;

export type PairingOptions = {
  // Of the card, where TCP listens
  address: string;
  getNetworks: () => Network[];
  pcName: string;
  port?: number;
  discovery?: { host: string; port: number };
  limits?: typeof PAIR_LIMITS;
  // Only for the tests, which can't make two exchanges have the same PIN
  derive?: typeof deriveSecrets;
  log?: (message: string) => void;
};

export type PairingEnd = {
  // "lost" is a console that left or failed after the right PIN
  reason: "paired" | "attempts" | "sessions" | "timeout" | "lost" | "listen" | "closed";
  // Of the error of "listen"
  code?: string | undefined;
};

export type Pairing = {
  // "none" if no console is showing a PIN, which doesn't use up an attempt
  enterPin: (pin: string) => "accepted" | "wrong" | "none";
  // The key of the device once it has saved it, or null if the run ends without that
  waitForDevice: () => Promise<string | null>;
  close: () => void;
  ended: Promise<PairingEnd>;
};

type State =
  | { step: "hello" }
  | { step: "exchange"; commitment: Buffer; keys: ReturnType<typeof createPairingKeys> }
  | { step: "ready" | "accepted"; secrets: PairingSecrets };

type Session = {
  socket: Socket;
  source: string;
  // Of the message that is expected, which can come in parts
  received: Buffer;
  state: State;
  timer?: NodeJS.Timeout;
};

export function startPairing(options: PairingOptions): Pairing {
  const { address, getNetworks, pcName, port = PAIR_PORT, limits = PAIR_LIMITS, log = console.log } = options;
  const { discovery = { host: "0.0.0.0", port: PAIR_PORT }, derive = deriveSecrets } = options;
  const name = Buffer.from(pcName);
  if (name.length > PAIRING_NAME_MAX_BYTES) {
    throw new Error(`The name must have at most ${PAIRING_NAME_MAX_BYTES} bytes`);
  }

  const sessions = new Set<Session>();
  const newConnections = new RateLimiter(limits.newConnectionsPerSecond);
  const queries = new RateLimiter(limits.queriesPerSecond);
  const answered = new Set<string>();
  let countedSessions = 0;
  let wrongPins = 0;
  let isAccepted = false;
  let isOver = false;
  let closeDiscovery: (() => void) | undefined;
  let saveTimer: NodeJS.Timeout | undefined;
  let resolveDevice: (key: string | null) => void;
  const device = new Promise<string | null>((resolve) => (resolveDevice = resolve));
  let resolveEnded: (end: PairingEnd) => void;
  const ended = new Promise<PairingEnd>((resolve) => (resolveEnded = resolve));

  const server = createServer(takeConnection);

  function stopListening(): void {
    closeDiscovery?.();
    closeDiscovery = undefined;
    server.close();
  }

  function finish(end: PairingEnd, key: string | null = null): void {
    if (isOver) {
      return;
    }
    isOver = true;
    clearTimeout(pinTimer);
    clearTimeout(saveTimer);
    stopListening();
    for (const session of sessions) {
      clearTimeout(session.timer);
      session.socket.destroy();
    }
    sessions.clear();
    resolveDevice(key);
    resolveEnded(end);
  }

  function drop(session: Session): void {
    // Also called again when its socket closes
    if (!sessions.delete(session)) {
      return;
    }
    clearTimeout(session.timer);
    session.socket.destroy();
    if (session.state.step === "accepted") {
      finish({ reason: "lost" });
    } else if (countedSessions >= limits.sessionsPerRun && [...sessions].every(({ state }) => state.step === "hello")) {
      finish({ reason: "sessions" });
    }
  }

  function takeConnection(socket: Socket): void {
    // A reset must not end the process, and "close" comes after it anyway
    socket.on("error", () => {});
    const source = socket.remoteAddress ?? "";
    const fromSource = [...sessions].filter((session) => session.source === source).length;
    if (isOver || isAccepted || !isHostOf(source, getNetworks()) || sessions.size >= limits.sessions
      || fromSource >= limits.sessionsPerSource || !newConnections.allow(source)) {
      socket.destroy();
      return;
    }
    const session: Session = { socket, source, received: Buffer.alloc(0), state: { step: "hello" } };
    session.timer = setTimeout(() => drop(session), limits.exchangeTimeoutMs);
    sessions.add(session);
    socket.on("data", (chunk) => receive(session, chunk));
    // As soon as it says that it leaves, so that its PIN can't be accepted
    socket.on("end", () => drop(session));
    socket.on("close", () => drop(session));
  }

  // The bytes of the message that each step expects. In "ready", nothing is.
  function expectedBytes({ step }: State): number {
    return { hello: M1_BYTES, exchange: M3_BYTES, ready: 0, accepted: PAIRING_HASH_BYTES }[step];
  }

  function receive(session: Session, chunk: Buffer): void {
    if (!sessions.has(session)) {
      return;
    }
    const expected = expectedBytes(session.state);
    // Nothing may be sent before its turn, so a longer message is not kept
    if (session.received.length + chunk.length > expected) {
      drop(session);
      return;
    }
    session.received = Buffer.concat([session.received, chunk]);
    if (session.received.length < expected) {
      return;
    }
    const message = session.received;
    session.received = Buffer.alloc(0);

    if (session.state.step === "hello") {
      receiveCommitment(session, message);
    } else if (session.state.step === "exchange") {
      receivePublicKey(session, session.state, message);
    } else if (session.state.step === "accepted") {
      const { key, deviceMac } = session.state.secrets;
      if (timingSafeEqual(message, deviceMac)) {
        finish({ reason: "paired" }, key);
      } else {
        drop(session);
      }
    }
  }

  function receiveCommitment(session: Session, message: Buffer): void {
    if (!message.subarray(0, M1_HEADER.length).equals(M1_HEADER) || countedSessions >= limits.sessionsPerRun) {
      drop(session);
      return;
    }
    countedSessions++;
    const keys = createPairingKeys();
    session.state = { step: "exchange", commitment: message.subarray(M1_HEADER.length), keys };
    session.socket.write(Buffer.concat([keys.publicKey, keys.nonce]));
  }

  function receivePublicKey(session: Session, state: State & { step: "exchange" }, message: Buffer): void {
    const devicePublic = message.subarray(0, PAIRING_PUBLIC_BYTES);
    const deviceNonce = message.subarray(PAIRING_PUBLIC_BYTES);
    // Before anything is computed with what was received
    if (!timingSafeEqual(getCommitment(devicePublic, deviceNonce), state.commitment)) {
      drop(session);
      return;
    }
    const { publicKey: pcPublic, nonce: pcNonce, getShared } = state.keys;
    const shared = getShared(devicePublic);
    if (!shared) {
      drop(session);
      return;
    }
    session.state = { step: "ready", secrets: derive({ shared, devicePublic, deviceNonce, pcPublic, pcNonce }) };
    shared.fill(0);
    // From here on it waits for the user, which the time of the run limits
    clearTimeout(session.timer);
  }

  function enterPin(pin: string): "accepted" | "wrong" | "none" {
    const ready = [...sessions].flatMap((session) => (session.state.step === "ready" ? [{ session, secrets: session.state.secrets }] : []));
    if (isOver || isAccepted || ready.length === 0) {
      return "none";
    }
    const matches = ready.filter(({ secrets }) => secrets.pin === pin);
    const [match] = matches;
    if (!match || matches.length > 1) {
      if (++wrongPins >= limits.wrongPins) {
        finish({ reason: "attempts" });
      }
      // With the same PIN, there is no telling which one is the console of the user
      matches.forEach(({ session }) => drop(session));
      return "wrong";
    }

    const { session, secrets } = match;
    isAccepted = true;
    session.state = { step: "accepted", secrets };
    clearTimeout(pinTimer);
    saveTimer = setTimeout(() => finish({ reason: "timeout" }), limits.saveTimeoutMs);
    stopListening();
    for (const other of sessions) {
      if (other !== session) {
        drop(other);
      }
    }
    session.socket.write(Buffer.concat([Buffer.from([name.length]), name, secrets.getPcMac(pcName)]));
    return "accepted";
  }

  function answer(packet: Buffer, source: Source, tcpPort: number): Buffer | undefined {
    // All zeros after the nonce, so that the query is always longer than its answer
    const paddingAt = QUERY_HEADER.length + PAIRING_NONCE_BYTES;
    if (packet.length !== QUERY_BYTES || !packet.subarray(0, QUERY_HEADER.length).equals(QUERY_HEADER)
      || !packet.subarray(paddingAt).every((byte) => byte === 0)) {
      return;
    }
    // Never to a broadcast address. Before the limit, so that what is outside doesn't use it up.
    if (source.port === 0 || !isHostOf(source.address, getNetworks()) || !queries.allow(source.address)) {
      return;
    }
    const nonce = packet.subarray(QUERY_HEADER.length, paddingAt);
    const id = nonce.toString("hex");
    if (answered.has(id)) {
      return;
    }
    answered.add(id);
    if (answered.size > limits.rememberedNonces) {
      answered.delete(answered.values().next().value!);
    }
    const portBytes = Buffer.alloc(2);
    portBytes.writeUInt16BE(tcpPort);
    return Buffer.concat([ANSWER_HEADER, portBytes, nonce, Buffer.from([name.length]), name]);
  }

  function failListening(protocol: string, usedPort: number, error: NodeJS.ErrnoException): void {
    log(`Can't listen on ${protocol} port ${usedPort} (${error.code})`);
    finish({ reason: "listen", code: error.code });
  }

  const pinTimer = setTimeout(() => finish({ reason: "timeout" }), limits.pinTimeoutMs);
  server.on("error", (error: NodeJS.ErrnoException) => failListening("TCP", port, error));
  server.listen(port, address, () => {
    log(`Waiting for the console on TCP port ${port}`);
    // Only now, so that no answer points to a port that is not open
    closeDiscovery = openDiscovery(
      discovery,
      (packet, source) => answer(packet, source, port),
      () => log(`The console can find this PC on UDP port ${discovery.port}`),
      (error) => failListening("UDP", discovery.port, error),
    );
  });

  return { enterPin, waitForDevice: () => device, close: () => finish({ reason: "closed" }), ended };
}
