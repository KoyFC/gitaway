import { statSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import { type Config, getConfigPath, type LanConfig, readConfig, writeConfig } from "#utils/config.js";
import { NAME_REGEX } from "#utils/device-name.js";
import { LAN_PORT } from "#utils/lan-server.js";
import {
  findLanInterfaces, getNetworkCidr, getPrivateNetworks, isPhysicalCard, type Network,
} from "#utils/network.js";
import {
  applyPairing, END_MESSAGES, expandHome, findFirewall, getFirewallHint, getPcName, parsePin,
} from "#utils/pair-setup.js";
import { PAIR_PORT, type Pairing, type PairingEnd, startPairing } from "#utils/pairing-server.js";

// Adds a device that shows a PIN, asking for what the server needs. Run it with: npm run pair

// Aborted by Ctrl+C and Ctrl+D
const cancel = new AbortController();
let pairing: Pairing | undefined;

function getEndError({ reason, code }: PairingEnd): Error {
  if (code === "EADDRINUSE") {
    return new Error(`Port ${PAIR_PORT} is in use. Is another "npm run pair" running?`);
  }
  return new Error(`${END_MESSAGES[reason]}${code ? ` (${code})` : ""}. Nothing was saved: run npm run pair again`);
}

// Without the spaces around what was typed
type Ask = (question: string, signal?: AbortSignal) => Promise<string>;

async function confirm(ask: Ask, question: string): Promise<boolean> {
  return /^y(es)?$/i.test(await ask(`${question} [y/N] `));
}

async function askFolder(ask: Ask): Promise<string> {
  for (;;) {
    const answer = await ask("Folder with your repos: ");
    // npm runs the script in server/, whatever folder it was called from
    const folder = resolve(process.env.INIT_CWD ?? process.cwd(), expandHome(answer, homedir()));
    if (answer && statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
      return folder;
    }
    console.log("That is not a folder");
  }
}

// null if the user does not want the card after all
async function askCard(ask: Ask): Promise<string | null> {
  const found = findLanInterfaces(networkInterfaces(), isPhysicalCard);
  if (found.length === 0) {
    throw new Error("No network card has a private IPv4 address. Connect this PC to your network first");
  }
  console.log("Network cards:");
  found.forEach(({ name, network }, i) => console.log(`  ${i + 1}. ${name} (${network.address})`));
  let chosen = found.length === 1 ? found[0] : undefined;
  while (!chosen) {
    chosen = found[Number((await ask("Which one is in the network of the console? [1] ")) || 1) - 1];
  }
  console.log(`The server will answer on any private network that ${chosen.name} joins.`);
  return (await confirm(ask, `Use ${chosen.name}?`)) ? chosen.name : null;
}

// replace is true if there is a device with that name, whose key the user agrees to replace
async function askName(ask: Ask, { devices }: Config): Promise<{ name: string; replace: boolean }> {
  for (;;) {
    const name = (await ask("Name of the console [3ds]: ")) || "3ds";
    if (!NAME_REGEX.test(name)) {
      console.log("Use letters, digits, - and _, up to 32");
      continue;
    }
    const replace = devices.some((device) => device.name === name);
    if (!replace || (await confirm(ask, `There is already a device called ${name}. Replace its key?`))) {
      return { name, replace };
    }
  }
}

// Until the console accepts the PIN. It stops asking if the run ends on its own.
async function askPin(ask: Ask, run: Pairing): Promise<void> {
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
      return;
    }
    console.log(result === "none" ? "No console is showing a PIN yet" : "Wrong PIN");
  }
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
  const ask: Ask = async (question, signal = cancel.signal) =>
    (await terminal.question(question, { signal })).trim();

  try {
    const roots = config.roots.length === 0 ? [await askFolder(ask)] : undefined;

    const card = config.lan?.interface ?? (await askCard(ask));
    if (card === null) {
      console.log("Nothing was changed");
      process.exitCode = 1;
      return;
    }
    const lan: LanConfig | undefined = config.lan ? undefined : { interface: card };
    const getNetworks = (): Network[] => getPrivateNetworks(card, networkInterfaces());
    const network = getNetworks()[0];
    if (!network) {
      throw new Error(`${card} has no private IPv4 address now`);
    }

    const { name, replace } = await askName(ask, config);
    const write = await confirm(ask, "Let it commit in every repo?");

    console.log("\nIf the firewall blocks the console, run this. Port 8422 is only needed while pairing:\n");
    console.log(getFirewallHint(findFirewall(), getNetworkCidr(network), config.lan?.port ?? LAN_PORT));

    const run = startPairing({
      address: network.address,
      getNetworks,
      pcName: getPcName(hostname()),
      log: () => {},
    });
    pairing = run;
    await askPin(ask, run);
    console.log("The PIN is right. Now press A on the console");

    const key = await run.waitForDevice();
    if (cancel.signal.aborted && key === null) {
      throw cancel.signal.reason;
    }
    if (key === null) {
      throw getEndError(await run.ended);
    }

    let saved: ReturnType<typeof applyPairing>;
    try {
      // Read again, as it can have changed in the meantime
      const current: Config = readConfig(path) ?? { roots: [], devices: [] };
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
    console.log("A running server applies it on its own. If none is running, start it with: npm run dev");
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
