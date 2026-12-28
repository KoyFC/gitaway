import { constants } from "node:crypto";
import type { Server } from "node:http";
import { networkInterfaces } from "node:os";
import type { Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import express from "express";
import { findPsk } from "#contexts/devices/application/lan-secrets.js";
import type { Device } from "#contexts/devices/domain/device.entity.js";
import type { LanConfig } from "#utils/config.js";
import { createApp, type Dependencies } from "#utils/create-app.js";
import { createSecureServer } from "#utils/create-server.js";
import { createResponder, DISCOVERY_LIMITS, DISCOVERY_PORT, openDiscovery } from "#utils/discovery.js";
import { getPrivateNetworks, isHostOf, type Network } from "#utils/network.js";
import { RateLimiter } from "#utils/rate-limiter.js";

export const LAN_PORT = 8421;
// Whoever is in the network can connect before showing that it has a key
export const LAN_LIMITS = {
  handshakeTimeoutMs: 10_000,
  // At the same time from one address, so that it can't take every connection
  connectionsPerSource: 10,
  newConnectionsPerSecond: { perSource: 10, total: 50 },
};
// How often the address of the interface is looked at
const CHECK_INTERVAL_MS = 5_000;

export type LanOptions = {
  lan: LanConfig;
  devices: Device[];
  dependencies: Dependencies;
  getNetworks?: () => Network[];
  discovery?: { host: string; port: number };
  limits?: typeof LAN_LIMITS;
  checkIntervalMs?: number;
  log?: (message: string) => void;
  // Given what can't be opened now, each time that it changes
  onProblem?: (problems: string[]) => void;
};

// With keepConnections, the requests being answered are not cut
type Close = (keepConnections?: boolean) => void;

// Something open on the address of the interface. open returns how to close it.
type Endpoint = {
  open: (address: string, listening: (message: string) => void, failed: (message: string) => void) => Close;
  close?: Close | undefined;
  problem?: string | undefined;
};

// Answers on the local network, with discovery and TLS, while the interface has a private address. It
// closes with the main server, and nothing that happens to it affects that one. Returns how to stop it
// before that, which can leave the open connections to answer before the process ends.
export function startLanServer(
  mainServer: Server,
  options: LanOptions,
): (how?: { keepConnections: boolean }) => void {
  const { lan, devices, dependencies, limits = LAN_LIMITS, log = console.log } = options;
  const getNetworks = options.getNetworks ?? (() => getPrivateNetworks(lan.interface, networkInterfaces()));
  const port = lan.port ?? LAN_PORT;

  // The device whose PSK each connection used, which its requests must also have the key of
  const pskDevices = new WeakMap<object, Device>();
  // Its own app, so that its count of wrong keys is not the one of the main server
  const app = createApp(express(), {
    ...dependencies,
    isAllowedDevice: (device, req) => pskDevices.get(req.socket) === device,
  });
  const newConnections = new RateLimiter(limits.newConnectionsPerSecond);
  const { discovery = { host: "0.0.0.0", port: DISCOVERY_PORT } } = options;
  const respond = createResponder(devices, getNetworks, DISCOVERY_LIMITS);
  // The discovery only says where TLS is while it is there
  let isTcpListening = false;

  const tcp: Endpoint = {
    open(address, listening, failed) {
      const sockets = new Set<Socket>();
      const server = createSecureServer(
        {
          minVersion: "TLSv1.2",
          maxVersion: "TLSv1.2",
          ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
          // A resumed session would not say which device it is
          secureOptions: constants.SSL_OP_NO_TICKET | constants.SSL_OP_NO_RENEGOTIATION,
          handshakeTimeout: limits.handshakeTimeoutMs,
          pskCallback(socket: TLSSocket, identity: string) {
            const { psk, device } = findPsk(devices, identity);
            if (device) {
              pskDevices.set(socket, device);
            }
            return psk;
          },
        },
        app,
      );
      // TLS takes each connection from this event, so the ones that are not let in never
      // reach it: it would keep them until the end of the time for the handshake
      const takeConnection = server.listeners("connection") as ((socket: Socket) => void)[];
      server.removeAllListeners("connection");
      server.on("connection", (socket: Socket) => {
        const source = socket.remoteAddress ?? "";
        const open = [...sockets].filter((other) => other.remoteAddress === source).length;
        if (!isHostOf(source, getNetworks()) || open >= limits.connectionsPerSource || !newConnections.allow(source)) {
          socket.destroy();
          return;
        }
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        takeConnection.forEach((take) => take.call(server, socket));
      });
      server.on("error", (error: NodeJS.ErrnoException) => {
        failed(`Local network: can't listen on TCP port ${port} (${error.code}). Trying again`);
      });
      server.listen(port, address, () => {
        isTcpListening = true;
        listening(`Answering on the local network (${lan.interface}, TCP port ${port})`);
      });

      return (keepConnections) => {
        isTcpListening = false;
        // It also closes the connections that are not being answered
        server.close();
        if (!keepConnections) {
          // Also the ones that have not ended their handshake
          sockets.forEach((socket) => socket.destroy());
        }
      };
    },
  };
  const udp: Endpoint = {
    open(_address, listening, failed) {
      return openDiscovery(
        discovery,
        (packet, source) => (isTcpListening ? respond(packet, source, port) : undefined),
        () => listening(`Devices can find this server on the local network (UDP port ${discovery.port})`),
        (error) => failed(`Local network: can't listen on UDP port ${discovery.port} (${error.code}). Trying again`),
      );
    },
  };
  const endpoints = [tcp, udp];
  let isStopped = false;
  function reportProblems(): void {
    if (!isStopped) {
      options.onProblem?.(endpoints.flatMap(({ problem }) => problem ?? []));
    }
  }

  let current: string | undefined | null = null;
  function closeAll(keepConnections = false): void {
    for (const endpoint of endpoints) {
      endpoint.close?.(keepConnections);
      endpoint.close = undefined;
    }
  }
  function check(): void {
    const address = getNetworks()[0]?.address;
    if (address !== current) {
      closeAll();
      current = address;
      if (!address) {
        log(`Local network: waiting for ${lan.interface} to have a private IPv4 address`);
      }
    }
    if (!address) {
      return;
    }
    for (const endpoint of endpoints) {
      endpoint.close ??= endpoint.open(
        address,
        (message) => {
          endpoint.problem = undefined;
          log(message);
          reportProblems();
        },
        (message) => {
          endpoint.close?.();
          endpoint.close = undefined;
          // Said once, however many times it is tried
          if (endpoint.problem !== message) {
            endpoint.problem = message;
            log(message);
            reportProblems();
          }
        },
      );
    }
  }

  check();
  const timer = setInterval(check, options.checkIntervalMs ?? CHECK_INTERVAL_MS).unref();
  function stop(how?: { keepConnections: boolean }): void {
    isStopped = true;
    clearInterval(timer);
    closeAll(how?.keepConnections);
    // Once it is stopped, the main server closing must not cut what was left
    mainServer.off("close", onClose);
  }
  const onClose = () => stop();
  mainServer.on("close", onClose);

  return stop;
}
