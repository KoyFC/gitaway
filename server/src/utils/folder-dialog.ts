import { execFile, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

// The folder chooser of the desktop, which the server opens for the local page

const TIMEOUT_MS = 5 * 60_000;
const SYSTEMCTL_TIMEOUT_MS = 5_000;
// A path has at most 4096 bytes
const MAX_OUTPUT_BYTES = 8192;
const TITLE = "Folder with your repos";
// The ones that say which desktop to open the window in
const DESKTOP_VARIABLES = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CURRENT_DESKTOP"];
const ESCAPES: Record<string, string> = {
  a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"',
};

export type DialogResult =
  // null if it was cancelled
  | { status: "done"; path: string | null }
  // Without a program, or without a desktop to show it in
  | { status: "unavailable" }
  | { status: "failed" };

export type FolderDialog = {
  // Whether there is a program for it. It runs nothing.
  isAvailable: () => boolean;
  // The window is closed if the signal is aborted
  choose: (signal: AbortSignal) => Promise<DialogResult>;
};

export type FolderDialogOptions = {
  env?: NodeJS.ProcessEnv;
  // What "systemctl --user show-environment" prints
  readUserEnvironment?: () => Promise<string>;
  timeoutMs?: number;
};

export function createFolderDialog(options: FolderDialogOptions = {}): FolderDialog {
  const { env = process.env, readUserEnvironment = showUserEnvironment, timeoutMs = TIMEOUT_MS } = options;

  return {
    isAvailable: () => findProgram(env) !== undefined,
    async choose(signal) {
      // The server can have started before the desktop, so its variables are asked for now
      const own = { ...env, ...getDesktopVariables(await readUserEnvironment()) };
      const program = findProgram(own);
      // Without a display they end as when the user cancels
      if (program === undefined || (!own.DISPLAY && !own.WAYLAND_DISPLAY)) {
        return { status: "unavailable" };
      }
      if (signal.aborted) {
        return { status: "done", path: null };
      }
      return run(program, own, signal, timeoutMs);
    },
  };
}

// The values of the variables of a desktop. One that can't be read is left out.
export function getDesktopVariables(output: string): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const at = line.indexOf("=");
    const name = line.slice(0, at);
    if (at < 0 || !DESKTOP_VARIABLES.includes(name)) {
      continue;
    }
    const value = parseValue(line.slice(at + 1));
    if (value !== undefined) {
      variables[name] = value;
    }
  }
  return variables;
}

// systemctl writes as $'...' the values with special characters
function parseValue(value: string): string | undefined {
  if (!value.startsWith("$'")) {
    return /^["']/.test(value) ? undefined : value;
  }
  const quoted = /^\$'((?:[^'\\]|\\.)*)'$/.exec(value)?.[1];
  if (quoted === undefined) {
    return undefined;
  }
  let isKnown = true;
  const parsed = quoted.replace(/\\(.)/g, (_, character: string) => {
    const meaning = ESCAPES[character];
    isKnown &&= meaning !== undefined;
    return meaning ?? "";
  });
  return isKnown ? parsed : undefined;
}

function showUserEnvironment(): Promise<string> {
  return new Promise((resolve) => {
    // Without systemd, the variables of the server are used
    execFile("systemctl", ["--user", "show-environment"], { timeout: SYSTEMCTL_TIMEOUT_MS },
      (error, stdout) => resolve(error ? "" : stdout));
  });
}

type Program = { file: string; args: string[] };

// kdialog first on KDE, and zenity first anywhere else
function findProgram(env: NodeJS.ProcessEnv): Program | undefined {
  const programs = [
    { name: "zenity", args: ["--file-selection", "--directory", `--title=${TITLE}`] },
    { name: "kdialog", args: ["--getexistingdirectory", env.HOME || homedir(), "--title", TITLE] },
  ];
  if (env.XDG_CURRENT_DESKTOP?.split(":").includes("KDE")) {
    programs.reverse();
  }
  for (const { name, args } of programs) {
    for (const folder of (env.PATH ?? "").split(delimiter)) {
      const file = join(folder, name);
      if (folder.startsWith("/") && isProgram(file)) {
        return { file, args };
      }
    }
  }
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function run({ file, args }: Program, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs: number): Promise<DialogResult> {
  return new Promise((resolve) => {
    const output: Buffer[] = [];
    let size = 0;
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "ignore"] });
    // Closing it is the same as cancelling it
    let isClosed = false;
    const close = () => {
      isClosed = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(close, timeoutMs);
    signal.addEventListener("abort", close);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT_BYTES) {
        output.push(chunk);
      }
    });
    function finish(result: DialogResult): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", close);
      resolve(result);
    }
    child.on("error", () => finish({ status: "failed" }));
    child.on("close", (code) => {
      // Both programs end with 1 when the user cancels
      if (isClosed || code === 1) {
        finish({ status: "done", path: null });
      } else if (code !== 0 || size > MAX_OUTPUT_BYTES) {
        finish({ status: "failed" });
      } else {
        // Only the last line break, as a name can end with spaces
        const path = Buffer.concat(output).toString("utf8").replace(/\n$/, "");
        finish({ status: "done", path: path || null });
      }
    });
  });
}
