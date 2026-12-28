import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { hashDeviceKey } from "#contexts/devices/application/device-key.js";
import {
  checkRepoList, invalidRequest, parseWrite, type SetupService,
} from "#contexts/setup/application/setup.service.js";
import { NAME_REGEX } from "#utils/device-name.js";
import { HttpError } from "#utils/http-error.js";
import { getPrivateNetworks } from "#utils/network.js";
import { applyPairing, END_MESSAGES, parsePin } from "#utils/pair-setup.js";
import {
  PAIR_LIMITS, PAIR_PORT, type Pairing, type PairingEnd, type PairingOptions, startPairing,
} from "#utils/pairing-server.js";

// Pairing from the local page. The same as "npm run pair", with the questions answered
// in the page.

export type PairingState =
  | { step: "idle" }
  // "accepted" is after the right PIN, until the console saves its key
  | { step: "waiting" | "accepted"; name: string; endsAt: number }
  // The name can be another one than the asked, if that one was taken meanwhile
  | { step: "paired"; name: string; asked: string }
  | { step: "failed"; message: string };

export type PairingServiceOptions = {
  setup: SetupService;
  pcName: string;
  getInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  // Only for the tests, which can't use the network nor its ports
  pairing?: Partial<Pick<PairingOptions, "address" | "getNetworks" | "port" | "discovery" | "limits">>;
};

type Choice = { name: string; write: boolean | string[]; replace: boolean };

export class PairingService {
  private state: PairingState = { step: "idle" };
  private run: Pairing | undefined;
  // While a run is being prepared, so that another one is not started meanwhile
  private isStarting = false;
  private isClosed = false;

  constructor(private options: PairingServiceOptions) {}

  getState(): PairingState {
    return this.state;
  }

  async start(revision: unknown, name: unknown, write: unknown, replace: unknown): Promise<void> {
    if (typeof name !== "string" || !NAME_REGEX.test(name)) {
      throw new HttpError(400, "Use letters, digits, - and _ in the name, up to 32", "invalid-name");
    }
    const wanted = parseWrite(write);
    if (typeof replace !== "boolean") {
      throw invalidRequest("replace must be true or false");
    }
    if (this.isStarting || this.run) {
      throw new HttpError(409, "A device is already being paired", "pairing-busy");
    }
    this.isStarting = true;
    try {
      const found = await this.options.setup.findRepoPaths(wanted);
      this.open(revision, { name, write: wanted, replace }, found);
    } finally {
      this.isStarting = false;
    }
  }

  // "none" if no console is showing a PIN yet, which is not a failure
  enterPin(pin: unknown): "accepted" | "wrong" | "none" {
    const { run, state } = this;
    if (!run || state.step !== "waiting") {
      throw new HttpError(409, "No PIN is expected now", "not-waiting");
    }
    const digits = typeof pin === "string" ? parsePin(pin) : undefined;
    if (digits === undefined) {
      throw new HttpError(400, "The PIN has 6 digits", "invalid-pin");
    }
    const result = run.enterPin(digits);
    if (result === "accepted") {
      this.state = { step: "accepted", name: state.name, endsAt: Date.now() + this.getLimits().saveTimeoutMs };
    }
    return result;
  }

  // Ends the run that there is, or forgets how the last one ended
  cancel(): void {
    const { run } = this;
    // Forgotten first, so that its end is not shown
    this.run = undefined;
    this.state = { step: "idle" };
    run?.close();
  }

  // When the server stops
  close(): void {
    this.isClosed = true;
    this.cancel();
  }

  // With nothing to await, so that the checks still hold when the run starts
  private open(revision: unknown, choice: Choice, found: string[]): void {
    const { setup, pcName } = this.options;
    const { lan, devices } = setup.readConfigAt(revision);
    const getNetworks = () => (lan
      ? getPrivateNetworks(lan.interface, (this.options.getInterfaces ?? networkInterfaces)())
      : []);
    const network = getNetworks()[0];
    if (!network) {
      throw new HttpError(409, "Turn the local network on first, and wait until it has an address", "lan-off");
    }
    const old = devices.find((device) => device.name === choice.name);
    if (old && !choice.replace) {
      throw new HttpError(409, "There is already a device with that name", "name-taken");
    }
    checkRepoList(choice.write, found, old?.write);
    if (this.isClosed) {
      return;
    }

    const run = startPairing({
      address: network.address,
      getNetworks,
      pcName,
      // Nothing of a run goes to the log
      log: () => {},
      ...this.options.pairing,
    });
    this.run = run;
    this.state = { step: "waiting", name: choice.name, endsAt: Date.now() + this.getLimits().pinTimeoutMs };
    // Only the key of a device that was there when the user agreed is replaced
    const agreed = { ...choice, replace: old !== undefined };
    void Promise.all([run.waitForDevice(), run.ended]).then(([key, end]) => {
      if (this.run === run) {
        this.run = undefined;
        this.state = key === null ? getFailure(end) : this.save(agreed, hashDeviceKey(key));
      }
    });
  }

  // The file is read again, so that what changed while pairing is kept
  private save(choice: Choice, keyHash: string): PairingState {
    let name = choice.name;
    try {
      this.options.setup.update((current) => {
        const saved = applyPairing(current, { ...choice, keyHash });
        name = saved.name;
        return saved.config;
      });
    } catch (error) {
      // The console already has a key that this PC does not know
      const reason = error instanceof HttpError ? error.message : "Can't save the config file";
      return { step: "failed", message: `${reason}. Then pair again, and replace this PC on the console` };
    }
    return { step: "paired", name, asked: choice.name };
  }

  private getLimits(): typeof PAIR_LIMITS {
    return this.options.pairing?.limits ?? PAIR_LIMITS;
  }
}

function getFailure({ reason, code }: PairingEnd): PairingState {
  if (code === "EADDRINUSE") {
    return { step: "failed", message: `Port ${PAIR_PORT} is in use. Is "npm run pair" running?` };
  }
  return { step: "failed", message: `${END_MESSAGES[reason]}${code ? ` (${code})` : ""}. Nothing was saved` };
}
