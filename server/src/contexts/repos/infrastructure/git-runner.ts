import { spawn } from "node:child_process";
import { GitTimeoutError } from "#contexts/repos/domain/repo.errors.js";

export type GitOptions = {
  // Reading stops here and git is killed
  maxBytes: number;
  // Exit codes that aren't an error, besides 0
  okCodes?: number[];
  // Git settings for this call, on top of the fixed ones
  config?: [key: string, value: string][];
  // The command changes the repo, so it is ended in a way that lets it remove its lock
  write?: boolean;
  // Sent to the standard input
  input?: string;
  // Used instead of the index of the repo
  indexFile?: string;
  // Ends the command, as when it takes too long
  signal?: AbortSignal;
  // Finds the hooks of the repo instead of turning them off. Only to list them.
  keepHooksPath?: boolean;
  // Reads the objects as they are, without the replacements of "git replace" or grafts
  rawObjects?: boolean;
}

export type GitOutput = {
  stdout: Buffer;
  code: number | null;
  // true if there was more output than maxBytes
  truncated: boolean;
}

const TIMEOUT_MS = 10_000;
// Writes can run slow things, like signing
const WRITE_TIMEOUT_MS = 30_000;
// A write that has to end is told again after this long, and then after twice as long each time
const KILL_RETRY_MS = 1_000;
const MAX_STDERR_CHARS = 2000;

// The user's git settings still apply, so these override the ones that
// could run programs or change the output we parse.
const FIXED_CONFIG: [string, string][] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  // Bigger files are reported as binary instead of being loaded in memory
  ["core.bigFileThreshold", "16m"],
  // git diff ignores GIT_OPTIONAL_LOCKS and would write the index
  ["diff.autoRefreshIndex", "false"],
  ["diff.renames", "true"],
  ["status.renames", "true"],
  ["diff.suppressBlankEmpty", "false"],
];

// Added to the ones above for the commands that write
const WRITE_CONFIG: [string, string][] = [
  // Never commit with a name or email that git made up
  ["user.useConfigOnly", "true"],
  ["i18n.commitEncoding", "UTF-8"],
];

// The only place that runs git. There is no shell, and callers never pass
// client input as an option: only as a path, after "--", or in the standard input.
export class GitRunner {
  constructor(private timeoutMs = TIMEOUT_MS, private writeTimeoutMs = WRITE_TIMEOUT_MS) {}

  // Settles only when git has ended, so the caller knows that it is not writing any more
  run(cwd: string, args: string[], options: GitOptions): Promise<GitOutput> {
    const { maxBytes, okCodes = [], write = false, input, signal } = options;

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError(args));
        return;
      }

      const child = spawn("git", args, {
        cwd,
        env: buildEnv(options),
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        // Its own process group, to end it with the programs that it starts. Also, Ctrl+C on
        // the server doesn't reach it, so the server ends what it was doing, and gpg and ssh
        // have no terminal to ask in.
        detached: true,
      });

      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let stderr = "";
      let inputError: Error | null = null;
      let retry: NodeJS.Timeout | undefined;

      function kill(): void {
        if (!write) {
          child.kill("SIGKILL");
          return;
        }
        if (retry === undefined) {
          endGroupUntilClose(KILL_RETRY_MS);
        }
      }

      // A program that was just being started doesn't get the first signal. The wait grows
      // so that a slow clean-up gets to finish, instead of being started again every time.
      function endGroupUntilClose(waitMs: number): void {
        endGroup();
        retry = setTimeout(() => endGroupUntilClose(waitMs * 2), waitMs);
      }

      function endGroup(): void {
        // Never SIGKILL: git has to remove its lock files. Without a pid it didn't start.
        if (child.pid === undefined) {
          return;
        }
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch (error) {
          // The group has already ended
          if (!hasCode(error, "ESRCH")) {
            throw error;
          }
        }
      }

      function onAbort(): void {
        aborted = true;
        kill();
      }

      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, write ? this.writeTimeoutMs : this.timeoutMs);
      signal?.addEventListener("abort", onAbort);

      function cleanUp(): void {
        clearTimeout(timer);
        clearTimeout(retry);
        signal?.removeEventListener("abort", onAbort);
      }

      // git can end without reading all of it, and its exit code tells what happened
      child.stdin?.on("error", (error) => {
        if (!hasCode(error, "EPIPE")) {
          inputError = error;
        }
      });
      child.stdin?.end(input);

      child.stdout?.on("data", (chunk: Buffer) => {
        if (truncated) {
          return;
        }
        chunks.push(chunk.subarray(0, maxBytes - size));
        size += chunk.length;
        if (size > maxBytes) {
          truncated = true;
          kill();
        }
      });

      child.stderr?.setEncoding("utf8").on("data", (text: string) => {
        stderr = (stderr + text).slice(0, MAX_STDERR_CHARS);
      });

      child.on("error", (error) => {
        cleanUp();
        reject(error);
      });

      child.on("close", (code) => {
        cleanUp();

        const succeeded = code === 0 || okCodes.includes(code ?? -1);
        // A write that ended well was done, even if it was about to be ended
        const interrupted = (timedOut || aborted) && !(write && code === 0);
        // A read with too much output was ended for that, but a write must say that it was cut
        if (interrupted && (write || !truncated)) {
          reject(timedOut ? new GitTimeoutError() : abortError(args));
          return;
        }
        if (!truncated && !succeeded) {
          // It has absolute paths, so it must only reach the console (see error.middleware.ts)
          reject(new Error(`git ${args[0]} failed with code ${code}: ${stderr.trim()}`));
          return;
        }
        if (inputError) {
          reject(inputError);
          return;
        }
        resolve({ stdout: Buffer.concat(chunks), code, truncated });
      });
    });
  }
}

// For the lists that git reads from the standard input with -z
export function nulTerminated(items: string[]): string {
  return items.map((item) => `${item}\0`).join("");
}

function abortError(args: string[]): Error {
  return new Error(`git ${args[0]} was aborted`);
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function buildEnv({ config = [], write, indexFile, keepHooksPath, rawObjects }: GitOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};

  // Inherited variables like GIT_DIR would point git to another repo
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith("GIT_")) {
      env[name] = value;
    }
  }

  env.LC_ALL = "C";
  // Don't write to the index, not even to refresh it
  env.GIT_OPTIONAL_LOCKS = "0";
  // Don't download missing objects in partial clones
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  // A file called "*.ts" is just that file, not a pattern
  env.GIT_LITERAL_PATHSPECS = "1";
  // Otherwise the history could show what was never committed
  if (rawObjects) {
    env.GIT_NO_REPLACE_OBJECTS = "1";
    env.GIT_GRAFT_FILE = "/dev/null";
  }
  if (indexFile !== undefined) {
    env.GIT_INDEX_FILE = indexFile;
  }
  if (write) {
    // ssh must not open a window to ask for a password, as when signing with an SSH key
    env.SSH_ASKPASS_REQUIRE = "never";
  }

  let fixed = FIXED_CONFIG;
  if (keepHooksPath) {
    fixed = fixed.filter(([key]) => key !== "core.hooksPath");
  }
  if (write) {
    // It would change how the content is stored
    fixed = [...fixed.filter(([key]) => key !== "core.bigFileThreshold"), ...WRITE_CONFIG];
  }
  const entries = [...fixed, ...config];

  // Same as "git -c key=value", but it also works for keys with "=" in them
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });

  return env;
}
