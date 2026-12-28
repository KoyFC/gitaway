import { spawn } from "node:child_process";
import { chmodSync, lstatSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { isAbsolute, join } from "node:path";

// The client of the socket that gives links to the local page, and what it shares with
// the server of that socket

const TIMEOUT_MS = 5_000;
const MAX_ANSWER_LENGTH = 1024;
// The installed command, or the script of the repo
export const OPEN_WITH = "with gitaway, or with npm run page from the repo";
const NOT_RUNNING = "gitaway is not running, or runs without the page (its log says why). Start it with gitaway, or with npm run dev from the repo";

// What the command "gitaway" answers by starting the service
export class NotRunningError extends Error {
  constructor() {
    super(NOT_RUNNING);
  }
}

// Where the socket and the file that opens the browser are, inside the folder of the user
export function getPageFolder(runtimeDir: string | undefined): string {
  // Only an absolute one counts, as the specification of XDG says
  if (!runtimeDir || !isAbsolute(runtimeDir)) {
    throw new Error("XDG_RUNTIME_DIR is not set, so there is no safe place for the link of the page");
  }
  return join(runtimeDir, "gitaway");
}

// With the port, so that two servers don't share it
export function getSocketPath(folder: string, port: number): string {
  return join(folder, `page-${port}.sock`);
}

// Nothing is fixed: a folder that others could have touched is not used
export function checkPageFolder(folder: string): void {
  // lstat, so that a link is not followed
  const stats = lstatSync(folder);
  if (!stats.isDirectory() || stats.uid !== process.getuid!() || (stats.mode & 0o077) !== 0) {
    throw new Error(`${folder} must be a folder of yours that no one else can open (mode 700). Remove it and try again`);
  }
}

// Asks the running server for a link that opens the page once
export function requestPageLink(socketPath: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = "";
    const socket = connect(socketPath);
    const fail = (reason: string | Error) => {
      socket.destroy();
      reject(typeof reason === "string" ? new Error(reason) : reason);
    };
    socket.setTimeout(TIMEOUT_MS, () => fail("The server does not answer"));
    socket.setEncoding("utf8");
    socket.on("data", (text: string) => {
      answer += text;
      if (answer.length > MAX_ANSWER_LENGTH) {
        fail("The answer of the server is too long");
      }
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const isMissing = error.code === "ENOENT" || error.code === "ECONNREFUSED";
      fail(isMissing ? new NotRunningError() : `Can't ask for the link (${error.code})`);
    });
    socket.on("end", () => {
      // It goes into an HTML file, so nothing else is accepted
      const expected = new RegExp(`^\\{"url":"(http://127\\.0\\.0\\.1:${port}/#code=[A-Za-z0-9_-]+)"\\}\n$`);
      const url = expected.exec(answer)?.[1];
      if (url === undefined) {
        fail("The answer of the server is not a link of the page");
        return;
      }
      resolve(url);
    });
  });
}

export type OpenOptions = {
  runtimeDir: string | undefined;
  port: number;
  // Whether someone reads what is printed. Otherwise it would end in a log.
  isTty: boolean;
  log?: (message: string) => void;
};

// False if the browser could not be opened, after saying what to do instead
export async function openPage({ runtimeDir, port, isTty, log = console.log }: OpenOptions): Promise<boolean> {
  const folder = getPageFolder(runtimeDir);
  try {
    checkPageFolder(folder);
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new NotRunningError() : error;
  }
  const url = await requestPageLink(getSocketPath(folder, port), port);

  // The browser gets a file, so that the code is not in the list of processes
  const file = join(folder, "open.html");
  // Removed and created again, so that a link left there is not followed
  rmSync(file, { force: true });
  writeFileSync(file, `<!DOCTYPE html>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=${url}">
<title>gitaway</title>
`, { flag: "wx", mode: 0o600 });
  // The umask can change the mode above
  chmodSync(file, 0o600);

  if (isTty) {
    log(`Open the page with this link, which works once and for a minute:\n  ${url}`);
  }
  if (await openFile(file)) {
    log("Opening the page in your browser");
    return true;
  }
  log(`Can't run xdg-open. Open this file in your browser: ${file}`);
  return false;
}

// False if xdg-open could not open it. It can stay running with the browser, so it is not
// waited for long.
function openFile(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("xdg-open", [file], { detached: true, stdio: "ignore" });
    const timer = setTimeout(() => finish(true), TIMEOUT_MS);
    function finish(opened: boolean): void {
      clearTimeout(timer);
      child.unref();
      resolve(opened);
    }
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0));
  });
}
