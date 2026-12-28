// The local page. Names, paths and titles come from outside, so they are only ever set
// as text.

const SESSION_KEY = "session";
const OPEN_AGAIN = "Open the page again with: npm run page";
const POLL_MS = 2_000;
const DATE_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

// What the server answers
type State = {
  pcName: string;
  configProblem: string | null;
  devices: { id: string; name: string; write: boolean | string[] }[];
  folders: { path: string; problem: string | null }[];
  lan: { interface: string; port: number; address: string | null; problems: string[] } | null;
  interfaces: { name: string; address: string }[];
  firewall: string | null;
};
type Repo = { path: string; name: string; folder: string };
type Commit = { date: string; device: string; repo: string; branch: string; hash: string; title: string };

class SessionOver extends Error {}
// The server answered, but with an error
class ServerError extends Error {}

function byId(id: string): HTMLElement {
  return document.getElementById(id)!;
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

function drawDevices({ devices }: State): void {
  draw("devices", devices, () => {
    if (devices.length === 0) {
      return [element("p", "No devices yet. Add one with: npm run pair", "muted")];
    }
    return [list(devices.map(({ name, write }) => {
      const row = [element("p", name, "name")];
      if (Array.isArray(write)) {
        row.push(element("p", "Can commit only in:", "muted"), list(write.map((path) => [element("span", path)])));
      } else {
        row.push(element("p", write ? "Can commit in every repo, also in new ones" : "Read only", "muted"));
      }
      return row;
    }))];
  });
}

// repos is null while they are looked for
function drawFolders({ folders }: State, repos: Repo[] | null): void {
  draw("folders", [folders, repos], () => {
    if (folders.length === 0) {
      return [element("p", "No folders yet. Run npm run pair, or add them to roots in config.json", "muted")];
    }
    return [list(folders.map(({ path, problem }) => {
      const row = [element("p", path, "name")];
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
      return row;
    }))];
  });
}

function drawLan({ lan, interfaces, firewall }: State): void {
  draw("lan", [lan, interfaces, firewall], () => {
    const cards = interfaces.map(({ name, address }) => `${name} (${address})`).join(", ");
    const parts: Node[] = [];
    if (lan === null) {
      parts.push(element("p", "Off. To turn it on, run: npm run pair"));
    } else {
      parts.push(element("p", lan.address === null
        ? `Waiting for ${lan.interface} to have a private IPv4 address`
        : `On, through ${lan.interface}: ${lan.address}, TCP port ${lan.port}`));
      parts.push(...lan.problems.map((problem) => element("p", problem, "warning")));
    }
    parts.push(element("p", `Network cards of this PC: ${cards || "none with a private address"}`, "muted"));
    if (firewall !== null) {
      parts.push(element("p", "If the firewall blocks a device, run this in a terminal:", "muted"), element("pre", firewall));
    }
    return parts;
  });
}

function drawCommits(commits: Commit[]): void {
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

async function get<T>(path: string): Promise<T> {
  const token = sessionStorage.getItem(SESSION_KEY);
  if (token === null) {
    throw new SessionOver();
  }
  const res = await fetch(`/page/api/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    throw new SessionOver();
  }
  if (!res.ok) {
    throw new ServerError(`The answer was ${res.status}`);
  }
  return (await res.json()) as T;
}

let repos: Repo[] | null = null;
// The folders that the repos were looked for in, or null to look again
let searched: string | null = null;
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
    const state = await get<State>("state");
    byId("pc").textContent = state.pcName;
    setMessage("problem", state.configProblem ?? "");
    drawDevices(state);
    const folders = JSON.stringify(state.folders);
    // The repos of the old folders say nothing about the new ones
    if (searched !== null && folders !== searched) {
      repos = null;
    }
    drawFolders(state, repos);
    drawLan(state);
    byId("content").hidden = false;
    // Looking for them walks the disk, so only when the folders change
    if (folders !== searched) {
      repos = (await get<{ repos: Repo[] }>("repos")).repos;
      searched = folders;
      drawFolders(state, repos);
    }
    // The last one, so that a history that can't be read leaves the rest
    drawCommits((await get<{ commits: Commit[] }>("commits")).commits);
    setMessage("notice", "");
  } catch (error) {
    if (error instanceof SessionOver) {
      isOver = true;
      sessionStorage.removeItem(SESSION_KEY);
      byId("content").hidden = true;
      setMessage("problem", "");
      setMessage("notice", OPEN_AGAIN);
    } else {
      setMessage("notice", error instanceof ServerError
        ? "gitaway answered with an error. Its log says why"
        : "Can't reach gitaway. Is it running?");
    }
  } finally {
    isBusy = false;
  }
  if (!isOver) {
    clearTimeout(timer);
    timer = setTimeout(poll, POLL_MS);
  }
}

async function start(): Promise<void> {
  const code = takeCode();
  if (code !== null) {
    await openSession(code);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      // There can be new repos since the tab was last seen
      searched = null;
      void poll();
    }
  });
  await poll();
}

// A new link pasted in this tab only changes the fragment, which loads nothing
window.addEventListener("hashchange", () => location.reload());

start().catch(() => setMessage("notice", "Can't reach gitaway. Is it running?"));
