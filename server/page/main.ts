// The local page. Names, paths and titles come from outside, so they are only ever set
// as text.

const SESSION_KEY = "session";
const CHECK_AGAIN = "The config changed. Check it and try again";
const UNREACHABLE = "Can't reach gitaway. Is it running?";
const POLL_MS = 2_000;
const DATE_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

// What the server answers
type Write = boolean | string[];
type Device = { id: string; name: string; write: Write };
type State = {
  revision: string;
  pcName: string;
  configProblem: string | null;
  devices: Device[];
  folders: { path: string; problem: string | null }[];
  lan: { interface: string; port: number; address: string | null; problems: string[] } | null;
  interfaces: { name: string; address: string }[];
  firewall: string | null;
  canChooseFolder: boolean;
  pairing: PairingState;
};
type PairingState =
  | { step: "idle" }
  | { step: "waiting"; name: string; endsAt: number }
  | { step: "accepted"; name: string; endsAt: number }
  | { step: "paired"; name: string; asked: string }
  | { step: "failed"; message: string };
type Repo = { path: string; name: string; folder: string };
type Commit = { date: string; device: string; repo: string; branch: string; hash: string; title: string };
type Section = "devices" | "folders" | "lan" | "pairing";

class SessionOver extends Error {}
// The server answered, but with an error
class ServerError extends Error {
  constructor(message: string, readonly code = "") {
    super(message);
  }
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function element(tag: string, content: string | Node[] = [], className = ""): HTMLElement {
  const created = document.createElement(tag);
  if (typeof content === "string") {
    created.textContent = content;
  } else {
    created.append(...content);
  }
  created.className = className;
  return created;
}

function button(text: string, onClick: (self: HTMLButtonElement) => void, className = ""): HTMLButtonElement {
  const created = element("button", text, className) as HTMLButtonElement;
  created.type = "button";
  created.addEventListener("click", () => onClick(created));
  return created;
}

// A radio or a checkbox with its text
function choice(
  type: "radio" | "checkbox",
  name: string,
  text: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
): HTMLElement {
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  return element("label", [input, element("span", text)], "choice");
}

function list(rows: Node[][]): HTMLElement {
  return element("ul", rows.map((row) => element("li", row)));
}

// Only when it changes, so that a screen reader doesn't say it again
function setMessage(id: string, message: string): void {
  const target = byId(id);
  if (target.textContent !== message) {
    target.textContent = message;
  }
  target.hidden = message === "";
}

function say(section: Section, message: string): void {
  setMessage(`${section}-message`, message);
}

// What each part shows now, so that it is only drawn again when it changes and a
// selection is not lost
const drawn = new Map<string, string>();

function draw(id: string, data: unknown, build: () => Node[]): void {
  const text = JSON.stringify(data);
  if (drawn.get(id) !== text) {
    drawn.set(id, text);
    byId(id).replaceChildren(...build());
  }
}

let current: State | null = null;
let repos: Repo[] | null = null;
// The folders that the repos were looked for in, or null to look again
let searched: string | null = null;
let commits: Commit[] = [];
// Counts the changes made from the page, so that an answer that was asked before one is
// not shown after it
let edits = 0;

// The permission of a device while it is being changed. The devices are not drawn again
// meanwhile, so that nothing of what is chosen is lost.
let editing: { id: string; revision: string; mode: "none" | "all" | "some"; paths: Set<string> } | null = null;
// While a button of the devices waits for the user or the server
let isDevicesBusy = false;
let chosenCard = "";

function render(state: State): void {
  current = state;
  // The repos of the old folders say nothing about the new ones
  if (searched !== null && JSON.stringify(state.folders) !== searched) {
    repos = null;
    searched = null;
  }
  byId("pc").textContent = state.pcName;
  setMessage("problem", state.configProblem ?? "");
  drawDevices(state);
  drawFolders(state);
  drawLan(state);
  drawPairing(state);
  byId("choose-folder").hidden = !state.canChooseFolder;
  byId("content").hidden = false;
}

function describeWrite(write: Write): Node[] {
  if (Array.isArray(write)) {
    return [element("p", "Can commit only in:", "muted"), list(write.map((path) => [element("span", path)]))];
  }
  return [element("p", write ? "Can commit in every repo, also in new ones" : "Read only", "muted")];
}

function drawDevices({ devices }: State): void {
  // A form or a question is open over what is shown
  if (editing || isDevicesBusy) {
    return;
  }
  draw("devices", [devices, repos === null], () => {
    if (devices.length === 0) {
      return [element("p", "No devices yet. Pair one below", "muted")];
    }
    return [list(devices.map((device) => buildDevice(device)))];
  });
}

function buildDevice(device: Device): Node[] {
  const change = button("Change permission", () => openEditor(device));
  change.dataset.device = device.id;
  // The repos are the choices of its form
  change.disabled = repos === null;
  const revoke = button("Revoke", (self) => void revokeDevice(device, self), "danger");
  return [
    element("p", device.name, "name"),
    ...describeWrite(device.write),
    element("div", [change, revoke], "actions"),
  ];
}

// Draws the devices again, with the form of the one that is being changed
function redrawDevices(): void {
  drawn.delete("devices");
  if (!current) {
    return;
  }
  const device = editing && current.devices.find(({ id }) => id === editing!.id);
  if (!device) {
    editing = null;
    drawDevices(current);
    return;
  }
  byId("devices").replaceChildren(list(current.devices.map((other) =>
    other.id === device.id ? buildEditor(device) : buildDevice(other))));
  // Only one form at a time
  for (const other of byId("devices").querySelectorAll<HTMLButtonElement>("li > .actions > button")) {
    other.disabled = true;
  }
}

function focusDevice(id: string): void {
  const target = byId("devices").querySelector<HTMLElement>(`[data-device="${CSS.escape(id)}"]`);
  (target ?? byId("devices-title")).focus();
}

function openEditor({ id, write }: Device): void {
  say("devices", "");
  editing = {
    id,
    revision: current!.revision,
    mode: write === true ? "all" : write === false ? "none" : "some",
    paths: new Set(Array.isArray(write) ? write : []),
  };
  redrawDevices();
  byId("devices").querySelector<HTMLInputElement>("input:checked")?.focus();
}

function closeEditor(): void {
  const { id } = editing!;
  editing = null;
  redrawDevices();
  focusDevice(id);
}

// Only those that have a checkbox: the others can't be unchecked
function getShownPaths(paths: Set<string>, listed: Write): string[] {
  // While they are looked for, the server says which ones it does not take
  if (repos === null) {
    return [...paths];
  }
  const shown = new Set([...repos.map(({ path }) => path), ...(Array.isArray(listed) ? listed : [])]);
  return [...paths].filter((path) => shown.has(path));
}

// The repos that can be in the list, and those that are in it but are not found now
function buildRepoChoices(paths: Set<string>, listed: Write): Node[] {
  if (repos === null) {
    return [element("p", "Looking for repos...", "muted")];
  }
  const found = new Map(repos.map(({ path, name }) => [path, name]));
  const gone = (Array.isArray(listed) ? listed : []).filter((path) => !found.has(path));
  const all = [
    ...[...found].map(([path, name]) => [path, `${name} (${path})`] as const),
    ...gone.map((path) => [path, `${path} (not found now)`] as const),
  ];
  if (all.length === 0) {
    return [element("p", "No repos found. Add a folder below first", "muted")];
  }
  return all.map(([path, text]) => choice("checkbox", "repo", text, paths.has(path), (checked) => {
    if (checked) {
      paths.add(path);
    } else {
      paths.delete(path);
    }
  }));
}

function buildEditor(device: Device): Node[] {
  const edit = editing!;
  const some = element("div", buildRepoChoices(edit.paths, device.write), "indented");
  some.hidden = edit.mode !== "some";
  const mode = (value: typeof edit.mode, text: string) => choice("radio", "mode", text, edit.mode === value, () => {
    edit.mode = value;
    some.hidden = value !== "some";
  });

  const fields = document.createElement("fieldset");
  const legend = element("legend", `What ${device.name} can do`, "muted");
  const save = element("button", "Save") as HTMLButtonElement;
  save.type = "submit";
  fields.append(
    legend,
    mode("none", "Read only"),
    mode("all", "Every repo, also new ones"),
    mode("some", "Only these repos"),
    some,
    element("div", [save, button("Cancel", closeEditor)], "actions"),
  );
  const form = document.createElement("form");
  form.append(fields);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveWrite(device, fields, save);
  });
  return [element("p", device.name, "name"), ...describeWrite(device.write), form];
}

async function saveWrite(device: Device, fields: HTMLFieldSetElement, save: HTMLButtonElement): Promise<void> {
  const edit = editing!;
  say("devices", "");
  if (edit.mode === "all" && device.write !== true && !(await confirmAction(
    `Let ${device.name} commit in every repo?`,
    `${device.name} will be able to create commits, with your name, in every repo of your folders, `
      + "also in the ones that you add later.",
    "Allow every repo",
    save,
  ))) {
    return;
  }
  const write = edit.mode === "some" ? getShownPaths(edit.paths, device.write) : edit.mode === "all";
  fields.disabled = true;
  const state = await change("devices", "devices/write", { revision: edit.revision, id: edit.id, write });
  fields.disabled = false;
  if (state) {
    editing = null;
    render(state);
    redrawDevices();
    focusDevice(edit.id);
  } else if (editing === edit && current) {
    // What was chosen stays, to try again over what there is now
    edit.revision = current.revision;
    redrawDevices();
  }
}

async function revokeDevice(device: Device, opener: HTMLButtonElement): Promise<void> {
  const { revision } = current!;
  say("devices", "");
  isDevicesBusy = true;
  let state: State | undefined;
  if (await confirmAction(
    `Revoke ${device.name}?`,
    `${device.name} stops having access at once. To connect again it has to be paired again.`,
    `Revoke ${device.name}`,
    opener,
  )) {
    // None of them while this one is on its way
    const buttons = [...byId("devices").querySelectorAll("button")].filter((other) => !other.disabled);
    buttons.forEach((other) => (other.disabled = true));
    state = await change("devices", "devices/remove", { revision, id: device.id });
    buttons.forEach((other) => (other.disabled = false));
  }
  isDevicesBusy = false;
  if (state) {
    drawn.delete("devices");
    render(state);
    byId("devices-title").focus();
  } else if (current) {
    drawDevices(current);
    // It can have been drawn again, over what there is now
    (opener.isConnected ? opener : byId("devices-title")).focus();
  }
}

// A question before something that can't be undone or that gives more access
function confirmAction(title: string, text: string, action: string, opener: HTMLElement): Promise<boolean> {
  const dialog = byId<HTMLDialogElement>("confirm");
  byId("confirm-title").textContent = title;
  byId("confirm-text").textContent = text;
  byId("confirm-yes").textContent = action;
  // Escape closes it without a value
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      opener.focus();
      resolve(dialog.returnValue === "yes");
    }, { once: true });
  });
}

function drawFolders({ folders }: State): void {
  draw("folders", [folders, repos], () => {
    if (folders.length === 0) {
      return [element("p", "No folders yet. Add one below", "muted")];
    }
    return [list(folders.map(({ path, problem }) => {
      const row: Node[] = [element("p", path, "name")];
      const found = repos?.filter((repo) => repo.folder === path);
      if (problem !== null) {
        row.push(element("p", `${problem}. It is searched again once it is there`, "warning"));
      } else if (found === undefined) {
        row.push(element("p", "Looking for repos...", "muted"));
      } else if (found.length === 0) {
        row.push(element("p", "No repos here that are not already listed in another folder", "muted"));
      } else {
        row.push(list(found.map((repo) => [element("span", repo.name)])));
      }
      const remove = button("Remove from gitaway", (self) => void removeFolder(path, self), "danger");
      row.push(element("div", [remove], "actions"));
      return row;
    }))];
  });
}

async function removeFolder(path: string, self: HTMLButtonElement): Promise<void> {
  say("folders", "");
  self.disabled = true;
  const state = await change("folders", "folders/remove", { revision: current!.revision, path });
  self.disabled = false;
  if (state) {
    render(state);
    byId("folders-title").focus();
    void poll();
  }
}

// The folder that was checked and waits to be added
let found: { path: string; revision: string } | null = null;

function showFound(path: string, count: number): void {
  found = { path, revision: current!.revision };
  const repoText = count === 1 ? "1 repo" : `${count} repos`;
  byId("found-text").textContent = `Found ${repoText} in ${path}`;
  byId("found").hidden = false;
}

function hideFound(): void {
  found = null;
  byId("found").hidden = true;
}

// Disables the controls while their request runs
async function whileBusy(controls: string[], run: () => Promise<void>): Promise<void> {
  const elements = controls.map((id) => byId<HTMLInputElement>(id));
  const buttons = [...byId("add-folder").querySelectorAll<HTMLButtonElement>("button")];
  const all = [...new Set<HTMLInputElement | HTMLButtonElement>([...elements, ...buttons])];
  all.forEach((control) => (control.disabled = true));
  try {
    await run();
  } finally {
    all.forEach((control) => (control.disabled = false));
  }
}

async function checkFolder(): Promise<void> {
  const input = byId<HTMLInputElement>("folder-path");
  hideFound();
  say("folders", "");
  await whileBusy(["folder-path"], async () => {
    try {
      const { path, repos: count } = await post<{ path: string; repos: number }>("folders/check", { path: input.value });
      showFound(path, count);
    } catch (error) {
      fail("folders", error);
    }
  });
  if (found) {
    byId("add-found").focus();
  } else {
    input.focus();
  }
}

async function chooseFolder(): Promise<void> {
  const input = byId<HTMLInputElement>("folder-path");
  say("folders", "Choose the folder in the window that opens on this PC");
  let isChosen = false;
  await whileBusy(["folder-path"], async () => {
    try {
      const { path } = await post<{ path: string | null }>("folders/choose", {});
      say("folders", "");
      if (path !== null) {
        input.value = path;
        isChosen = true;
      }
    } catch (error) {
      fail("folders", error);
    }
  });
  if (isChosen) {
    await checkFolder();
  } else {
    byId("choose-folder").focus();
  }
}

async function addFound(): Promise<void> {
  const folder = found!;
  say("folders", "");
  let state: State | undefined;
  await whileBusy(["folder-path"], async () => {
    state = await change("folders", "folders/add", folder);
  });
  if (state) {
    hideFound();
    byId<HTMLInputElement>("folder-path").value = "";
    render(state);
    byId("folder-path").focus();
    // Its repos are looked for now
    void poll();
  } else if (current) {
    folder.revision = current.revision;
  }
}

function drawLan({ lan, interfaces, firewall }: State): void {
  // Not while a card is being chosen
  if (byId("lan").querySelector("select:focus")) {
    return;
  }
  draw("lan", [lan, interfaces, firewall], () => {
    const parts: Node[] = [];
    if (lan === null) {
      parts.push(element("p", "Off", "muted"), ...buildLanOn(interfaces));
    } else {
      parts.push(element("p", lan.address === null
        ? `Waiting for ${lan.interface} to have a private IPv4 address`
        : `On, through ${lan.interface}: ${lan.address}, TCP port ${lan.port}`));
      parts.push(...lan.problems.map((problem) => element("p", problem, "warning")));
      parts.push(element("div", [button("Turn off", (self) => void setLan(null, self))], "actions"));
    }
    if (firewall !== null) {
      const copy = button("Copy", () => copyText(firewall, copy, "lan"));
      parts.push(
        element("p", "If the firewall blocks a device, run this in a terminal:", "muted"),
        element("pre", firewall),
        element("div", [copy], "actions"),
      );
    }
    return parts;
  });
}

function buildLanOn(interfaces: State["interfaces"]): Node[] {
  if (interfaces.length === 0) {
    return [element("p", "No network card has a private address. Connect this PC to your network first", "muted")];
  }
  const select = document.createElement("select");
  for (const { name, address } of interfaces) {
    select.add(new Option(`${name} (${address})`, name));
  }
  if (interfaces.some(({ name }) => name === chosenCard)) {
    select.value = chosenCard;
  }
  select.addEventListener("change", () => (chosenCard = select.value));
  return [
    element("label", [element("span", "Network card, the one in the network of your devices"), select]),
    element("p", "The server answers on any private network that this card joins, such as the Wi-Fi of a café "
      + "or of work, and not only at home. The firewall may block it.", "muted"),
    element("div", [button("Turn on", (self) => void setLan(select.value, self))], "actions"),
  ];
}

async function setLan(card: string | null, self: HTMLButtonElement): Promise<void> {
  say("lan", "");
  self.disabled = true;
  const state = await change("lan", "lan", { revision: current!.revision, interface: card });
  self.disabled = false;
  if (state) {
    render(state);
    byId("lan-title").focus();
  }
}

function copyText(text: string, self: HTMLElement, section: Section): void {
  navigator.clipboard.writeText(text).then(
    () => (self.textContent = "Copied"),
    () => say(section, "Can't copy. Select the commands and copy them"),
  );
}

// The permission chosen for the device to pair
const pairPaths = new Set<string>();
// The name and permission of the device that the form was filled with, as its key would
// be replaced, or null if there is none with the name
let pairMatch: string | null = null;
let pairName = "";
// Counts the times that the permission was set, so that its checkboxes are drawn again
let pairFills = 0;
// Of what the form was filled with, or null if it was not touched
let pairRevision: string | null = null;
let pairStep: PairingState["step"] = "idle";

function getPairMode(): string {
  return document.querySelector<HTMLInputElement>('input[name="pair-mode"]:checked')!.value;
}

function setPairMode(mode: "none" | "all" | "some"): void {
  document.querySelector<HTMLInputElement>(`input[name="pair-mode"][value="${mode}"]`)!.checked = true;
}

// A device with the chosen name is replaced, so the form starts with what it can do
function drawPairForm({ devices, lan }: State): void {
  const name = byId<HTMLInputElement>("pair-name").value;
  const device = devices.find((other) => other.name === name);
  const match = device ? JSON.stringify([name, device.write]) : null;
  // Not over what the user chose for the same name: the start is refused, and then it is
  const isKept = pairRevision !== null && name === pairName;
  pairName = name;
  if (match !== pairMatch && !isKept) {
    pairPaths.clear();
    if (device) {
      setPairMode(device.write === true ? "all" : device.write === false ? "none" : "some");
      (Array.isArray(device.write) ? device.write : []).forEach((path) => pairPaths.add(path));
    } else {
      setPairMode("none");
    }
    byId<HTMLInputElement>("pair-replace").checked = false;
    pairMatch = match;
    pairRevision = null;
    pairFills++;
  }
  byId("pair-replace-row").hidden = !device;
  byId<HTMLInputElement>("pair-replace").required = device !== undefined;
  setMessage("pair-existing", device
    ? `There is already a device with this name. Now: ${describeShort(device.write)}`
    : "");

  const some = byId("pair-repos");
  some.hidden = getPairMode() !== "some";
  draw("pair-repos", [pairFills, repos, device?.write ?? false], () => buildRepoChoices(pairPaths, device?.write ?? false));

  const problem = lan === null ? "Turn the local network on first, below"
    : lan.address === null ? `Waiting for ${lan.interface} to have a private IPv4 address` : "";
  setMessage("pair-lan", problem);
  byId<HTMLButtonElement>("pair-start").disabled = problem !== "" || isStarting;
}

function describeShort(write: Write): string {
  if (Array.isArray(write)) {
    return `commits in ${write.length === 1 ? "1 repo" : `${write.length} repos`}`;
  }
  return write ? "commits in every repo" : "read only";
}

function drawPairing(state: State): void {
  const { pairing, firewall } = state;
  const { step } = pairing;
  const isRunning = pairing.step === "waiting" || pairing.step === "accepted";
  // Before anything is hidden, which would take the focus away
  const hadFocus = document.activeElement === document.body || byId("pairing").contains(document.activeElement);

  byId("pair-form").hidden = step !== "idle";
  byId("pair-run").hidden = !isRunning;
  byId("pair-end").hidden = step !== "paired" && step !== "failed";
  byId("pin-form").hidden = step !== "waiting";

  if (pairing.step === "idle") {
    drawPairForm(state);
  } else if (pairing.step === "waiting") {
    setMessage("pair-status", `Pairing ${pairing.name}. On the 3DS, press Y in Computers, and type here the PIN `
      + "that it shows. 3 wrong PINs end it");
    byId("pair-firewall").hidden = firewall === null;
    // Only when it changes, so that a selection is not lost
    const commands = byId("pair-firewall").querySelector("pre")!;
    if (commands.textContent !== (firewall ?? "")) {
      commands.textContent = firewall;
    }
  } else if (pairing.step === "accepted") {
    setMessage("pair-status", "The PIN is right. Now press A on the console");
  } else if (pairing.step === "paired") {
    setMessage("pair-end-text", pairing.name === pairing.asked
      ? `Paired ${pairing.name}`
      : `Paired as ${pairing.name}, as another device called ${pairing.asked} was added meanwhile`);
  } else {
    setMessage("pair-end-text", pairing.message);
  }
  drawTime();

  if (step !== pairStep) {
    pairStep = step;
    if (step !== "waiting") {
      byId<HTMLInputElement>("pin").value = "";
      setMessage("pin-result", "");
    }
    if (hadFocus) {
      const target = { idle: "pair-name", waiting: "pin", accepted: "pair-status", paired: "pair-dismiss", failed: "pair-dismiss" };
      byId(target[step]).focus();
    }
  }
}

// The time that is left of the run
function drawTime(): void {
  const pairing = current?.pairing;
  let text = "";
  if (pairing && (pairing.step === "waiting" || pairing.step === "accepted")) {
    const seconds = Math.max(0, Math.ceil((pairing.endsAt - Date.now()) / 1000));
    text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
  }
  setMessage("pair-time", text);
}

// While the start is asked for
let isStarting = false;

async function startPairing(): Promise<void> {
  const name = byId<HTMLInputElement>("pair-name").value;
  const replace = byId<HTMLInputElement>("pair-replace").checked;
  const mode = getPairMode();
  const old = current!.devices.find((device) => device.name === name);
  const write = mode === "some" ? getShownPaths(pairPaths, old?.write ?? false) : mode === "all";
  const revision = pairRevision ?? current!.revision;
  const start = byId<HTMLButtonElement>("pair-start");
  say("pairing", "");
  if (write === true && old?.write !== true && !(await confirmAction(
    `Let ${name} commit in every repo?`,
    `${name} will be able to create commits, with your name, in every repo of your folders, `
      + "also in the ones that you add later.",
    "Allow every repo",
    start,
  ))) {
    return;
  }
  isStarting = true;
  start.disabled = true;
  const state = await change("pairing", "pairing/start", { revision, name, write, replace });
  isStarting = false;
  start.disabled = false;
  if (state) {
    render(state);
  } else if (current) {
    // Filled again if the device changed, and then it is of what there is now
    pairRevision = null;
    drawPairForm(current);
    pairRevision = current.revision;
    start.focus();
  }
}

async function sendPin(): Promise<void> {
  const input = byId<HTMLInputElement>("pin");
  const send = byId<HTMLButtonElement>("pin-send");
  say("pairing", "");
  setMessage("pin-result", "");
  input.disabled = send.disabled = true;
  edits++;
  try {
    const { result } = await post<{ result: "accepted" | "wrong" | "none" }>("pairing/pin", { pin: input.value });
    edits++;
    if (result === "wrong") {
      input.value = "";
      setMessage("pin-result", "Wrong PIN");
    } else if (result === "none") {
      setMessage("pin-result", "No console is showing a PIN yet");
    }
    input.disabled = send.disabled = false;
    input.focus();
    await refresh();
  } catch (error) {
    edits++;
    fail("pairing", error);
  } finally {
    input.disabled = send.disabled = false;
  }
}

// Cancels the run, or forgets how the last one ended
async function cancelPairing(self: HTMLButtonElement): Promise<void> {
  say("pairing", "");
  self.disabled = true;
  const state = await change("pairing", "pairing/cancel", {});
  self.disabled = false;
  if (state) {
    // For the next one, the agreement to replace a key is asked again
    byId<HTMLInputElement>("pair-replace").checked = false;
    pairMatch = null;
    render(state);
    byId("pair-name").focus();
  }
}

function drawCommits(): void {
  draw("commits", commits, () => {
    if (commits.length === 0) {
      return [element("p", "No commits from a device yet. They show here once a device makes one", "muted")];
    }
    return [list(commits.map(({ date, device, repo, branch, hash, title }) => [
      element("p", title, "name"),
      element("p", `${new Date(date).toLocaleString("en", DATE_FORMAT)} · ${device} · ${repo} (${branch}) · ${hash.slice(0, 7)}`, "muted"),
    ]))];
  });
}

// The code of the link, which is removed from the address before anything else is done
function takeCode(): string | null {
  const code = new URLSearchParams(location.hash.slice(1)).get("code");
  history.replaceState(null, "", location.pathname);
  return code;
}

async function openSession(code: string): Promise<void> {
  // The link wins over the session that the tab had
  sessionStorage.removeItem(SESSION_KEY);
  const res = await fetch("/page/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (res.ok) {
    sessionStorage.setItem(SESSION_KEY, ((await res.json()) as { token: string }).token);
  }
}

// A request with the session. With a body, it is a POST.
async function send<T>(path: string, body?: unknown): Promise<T> {
  // Without a session it is asked too, as the answer says how to open the page again
  const token = sessionStorage.getItem(SESSION_KEY) ?? "";
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const init: RequestInit = { headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.method = "POST";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`/page/api/${path}`, init);
  if (res.status === 401) {
    const { message } = (await res.json().catch(() => ({}))) as { message?: string };
    throw new SessionOver(message ?? "The session is over");
  }
  if (!res.ok) {
    const { message, code } = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
    throw new ServerError(message ?? `The answer was ${res.status}`, code);
  }
  return (await res.json()) as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return send<T>(path, body);
}

// A change to the config. Returns the new state, or undefined if it could not be made, which
// is said in its section.
async function change(section: Section, path: string, body: unknown): Promise<State | undefined> {
  edits++;
  try {
    const state = await post<State>(path, body);
    // The user knows about this change, so it doesn't refuse the start of a pairing
    pairRevision = null;
    return state;
  } catch (error) {
    if (error instanceof ServerError && error.code === "config-changed") {
      say(section, CHECK_AGAIN);
      // If it fails, the next poll says why
      await refresh().catch(() => {});
    } else {
      fail(section, error);
    }
  } finally {
    edits++;
  }
}

function fail(section: Section, error: unknown): void {
  if (error instanceof SessionOver) {
    endSession(error.message);
  } else {
    say(section, error instanceof ServerError ? error.message : UNREACHABLE);
  }
}

function endSession(why: string): void {
  isOver = true;
  clearTimeout(timer);
  sessionStorage.removeItem(SESSION_KEY);
  byId<HTMLDialogElement>("confirm").close();
  byId("content").hidden = true;
  setMessage("problem", "");
  setMessage("notice", why);
}

// Shows what there is now
async function refresh(): Promise<void> {
  const at = edits;
  const state = await send<State>("state");
  if (at !== edits) {
    return;
  }
  const folders = JSON.stringify(state.folders);
  render(state);
  // Looking for them walks the disk, so only when the folders change
  if (folders !== searched) {
    const answer = await send<{ repos: Repo[] }>("repos");
    if (at !== edits) {
      return;
    }
    repos = answer.repos;
    searched = folders;
    render(state);
  }
}

let timer: number | undefined;
let isBusy = false;
let isOver = false;

// One at a time, and only while the tab can be seen
async function poll(): Promise<void> {
  clearTimeout(timer);
  if (isBusy || isOver || document.hidden) {
    return;
  }
  isBusy = true;
  try {
    await refresh();
    // The last one, so that a history that can't be read leaves the rest
    commits = (await send<{ commits: Commit[] }>("commits")).commits;
    drawCommits();
    setMessage("notice", "");
  } catch (error) {
    if (error instanceof SessionOver) {
      endSession(error.message);
    } else {
      setMessage("notice", error instanceof ServerError
        ? "gitaway answered with an error. Its log says why"
        : UNREACHABLE);
    }
  } finally {
    isBusy = false;
  }
  if (!isOver) {
    clearTimeout(timer);
    timer = setTimeout(poll, POLL_MS);
  }
}

function listen(): void {
  byId("add-folder").addEventListener("submit", (event) => {
    event.preventDefault();
    void checkFolder();
  });
  byId("folder-path").addEventListener("input", hideFound);
  byId("choose-folder").addEventListener("click", () => void chooseFolder());
  byId("add-found").addEventListener("click", () => void addFound());
  byId("discard-found").addEventListener("click", () => {
    hideFound();
    byId("folder-path").focus();
  });
  byId("pair-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void startPairing();
  });
  byId("pair-form").addEventListener("input", (event) => {
    const input = event.target as HTMLInputElement;
    if (current && (input.name === "pair-mode" || input.id === "pair-name")) {
      drawPairForm(current);
    }
    // What the user chose is of what is shown now
    pairRevision ??= current?.revision ?? null;
  });
  byId("pin-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void sendPin();
  });
  byId("pair-copy").addEventListener("click", () =>
    copyText(current?.firewall ?? "", byId("pair-copy"), "pairing"));
  for (const id of ["pair-cancel", "pair-dismiss"]) {
    byId<HTMLButtonElement>(id).addEventListener("click", () => void cancelPairing(byId<HTMLButtonElement>(id)));
  }
  setInterval(drawTime, 1_000);
  const dialog = byId<HTMLDialogElement>("confirm");
  byId("confirm-yes").addEventListener("click", () => dialog.close("yes"));
  byId("confirm-no").addEventListener("click", () => dialog.close());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      // There can be new repos since the tab was last seen
      searched = null;
      void poll();
    }
  });
}

async function start(): Promise<void> {
  const code = takeCode();
  if (code !== null) {
    await openSession(code);
  }
  listen();
  await poll();
}

// A new link pasted in this tab only changes the fragment, which loads nothing
window.addEventListener("hashchange", () => location.reload());

start().catch(() => setMessage("notice", UNREACHABLE));
