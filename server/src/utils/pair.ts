import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { type Config, getConfigPath, type LanConfig, readConfig, writeConfig } from "#utils/config.js";
import { NAME_REGEX } from "#utils/device-name.js";
import { LAN_PORT } from "#utils/lan-server.js";
import { findLanInterfaces, getNetworkCidr, getPrivateNetworks, type Network } from "#utils/network.js";
import { applyPairing, expandHome, type Firewall, getFirewallHint, getPcName, parsePin } from "#utils/pair-setup.js";
import { PAIR_PORT, type Pairing, type PairingEnd, startPairing } from "#utils/pairing-server.js";

// Adds a device that shows a PIN, asking for what the server needs. Run it with: npm run pair

const END_MESSAGES: Record<PairingEnd["reason"], string> = {
  paired: "Paired",
  attempts: "Too many wrong PINs",
  sessions: "Too many consoles tried to pair",
  timeout: "The time to pair ran out",
  lost: "The console left before saying that it saved the key",
  listen: `Can't listen on port ${PAIR_PORT}`,
  closed: "Cancelled",
};

// Aborted by Ctrl+C and Ctrl+D
const cancel = new AbortController();
let pairing: Pairing | undefined;

function getEndError({ reason, code }: PairingEnd): Error {
  if (code === "EADDRINUSE") {
    return new Error(`Port ${PAIR_PORT} is in use. Is another "npm run pair" running?`);
  }
  return new Error(`${END_MESSAGES[reason]}${code ? ` (${code})` : ""}. Nothing was saved: run npm run pair again`);
}

function findFirewall(): Firewall | undefined {
  const names: Firewall[] = ["ufw", "firewalld"];
  return names.find((name) => spawnSync("systemctl", ["is-active", "--quiet", name]).status === 0);
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("npm run pair asks questions, so it needs a terminal");
  }
  const path = getConfigPath();
  // Fails now if it is not valid, before asking anything
  const config: Config = readConfig(path) ?? { roots: [], devices: [] };

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const onClose = () => {
    cancel.abort();
    pairing?.close();
  };
  terminal.on("close", onClose);
  const ask = async (question: string, signal = cancel.signal) =>
    (await terminal.question(question, { signal })).trim();
  const confirm = async (question: string) => /^y(es)?$/i.test(await ask(`${question} [y/N] `));

  try {
    let roots: string[] | undefined;
    while (config.roots.length === 0 && !roots) {
      const answer = await ask("Folder with your repos: ");
      // npm runs the script in server/, whatever folder it was called from
      const folder = resolve(process.env.INIT_CWD ?? process.cwd(), expandHome(answer, homedir()));
      if (answer && statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
        roots = [folder];
      } else {
        console.log("That is not a folder");
      }
    }

    let lan: LanConfig | undefined;
    let card: string;
    if (config.lan) {
      card = config.lan.interface;
    } else {
      const found = findLanInterfaces(networkInterfaces(), (name) => existsSync(`/sys/class/net/${name}/device`));
      if (found.length === 0) {
        throw new Error("No network card has a private IPv4 address. Connect this PC to your network first");
      }
      console.log("Network cards:");
      found.forEach(({ name, network }, i) => console.log(`  ${i + 1}. ${name} (${network.address})`));
      let chosen = found.length === 1 ? found[0] : undefined;
      while (!chosen) {
        chosen = found[Number((await ask("Which one is in the network of the console? [1] ")) || 1) - 1];
      }
      card = chosen.name;
      console.log(`The server will answer on any private network that ${card} joins.`);
      if (!(await confirm(`Use ${card}?`))) {
        console.log("Nothing was changed");
        process.exitCode = 1;
        return;
      }
      lan = { interface: card };
    }
    const getNetworks = (): Network[] => getPrivateNetworks(card, networkInterfaces());
    const network = getNetworks()[0];
    if (!network) {
      throw new Error(`${card} has no private IPv4 address now`);
    }

    let name = "";
    let replace = false;
    while (!name) {
      const answer = (await ask("Name of the console [3ds]: ")) || "3ds";
      if (!NAME_REGEX.test(answer)) {
        console.log("Use letters, digits, - and _, up to 32");
        continue;
      }
      replace = config.devices.some((device) => device.name === answer);
      if (!replace || (await confirm(`There is already a device called ${answer}. Replace its key?`))) {
        name = answer;
      }
    }
    const write = await confirm("Let it commit in every repo?");

    console.log("\nIf the firewall blocks the console, run this. Port 8422 is only needed while pairing:\n");
    console.log(getFirewallHint(findFirewall(), getNetworkCidr(network), config.lan?.port ?? LAN_PORT));

    const run = startPairing({
      address: network.address,
      getNetworks,
      pcName: getPcName(hostname()),
      log: () => {},
    });
    pairing = run;
    // Stops the question of the PIN if the run ends on its own
    const over = new AbortController();
    void run.ended.then((end) => over.abort(end));

    console.log("\nOn the 3DS, press Y in Computers, and type here the PIN that it shows. There are 3 minutes");
    const signal = AbortSignal.any([cancel.signal, over.signal]);
    for (;;) {
      let answer: string;
      try {
        answer = await ask("PIN: ", signal);
      } catch (error) {
        if (cancel.signal.aborted) {
          throw error;
        }
        console.log();
        throw getEndError(await run.ended);
      }
      const pin = parsePin(answer);
      if (!pin) {
        console.log("The PIN has 6 digits");
        continue;
      }
      const result = run.enterPin(pin);
      if (result === "accepted") {
        break;
      }
      console.log(result === "none" ? "No console is showing a PIN yet" : "Wrong PIN");
    }
    console.log("The PIN is right. Now press A on the console");

    const key = await run.waitForDevice();
    if (cancel.signal.aborted && key === null) {
      throw cancel.signal.reason;
    }
    if (key === null) {
      throw getEndError(await run.ended);
    }

    let current: Config;
    let saved: ReturnType<typeof applyPairing>;
    try {
      // Read again, as it can have changed in the meantime
      current = readConfig(path) ?? { roots: [], devices: [] };
      saved = applyPairing(current, { ...(roots && { roots }), ...(lan && { lan }), name, keyHash: hashDeviceKey(key), write, replace });
      writeConfig(path, saved.config);
    } catch (error) {
      // The console already has a key that this PC does not know
      throw new Error(`Can't save ${path}: ${(error as Error).message}. Fix it and pair again, replacing this PC on the console`);
    }

    if (saved.name !== name) {
      console.log(`Another device called ${name} was added in the meantime, so this one is ${saved.name}`);
    }
    console.log(`Paired ${saved.name}, saved in ${path}`);
    console.log(
      roots && current.roots.length === 0
        ? "Start the server with: npm run dev. If one is running, restart it, as roots changed"
        : "A running server applies it on its own. If none is running, start it with: npm run dev",
    );
  } finally {
    pairing?.close();
    // Closing it here is not a cancel
    terminal.off("close", onClose);
    terminal.close();
  }
}

try {
  await main();
} catch (error) {
  if (cancel.signal.aborted) {
    console.log("\nCancelled. Nothing was saved");
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
}
