import { spawn } from "node:child_process";
import { GitTimeoutError } from "#contexts/repos/domain/repo.errors.js";

export type GitOptions = {
  // Reading stops here and git is killed
  maxBytes: number;
  // Exit codes that aren't an error, besides 0
  okCodes?: number[];
  // Git settings for this call, on top of the fixed ones
  config?: [key: string, value: string][];
}

export type GitOutput = {
  stdout: Buffer;
  code: number | null;
  // true if there was more output than maxBytes
  truncated: boolean;
}

const TIMEOUT_MS = 10_000;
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

// The only place that runs git. There is no shell, and callers never pass
// client input as an option: only as a path, after "--".
export class GitRunner {
  constructor(private timeoutMs = TIMEOUT_MS) {}

  run(cwd: string, args: string[], { maxBytes, okCodes = [], config = [] }: GitOptions): Promise<GitOutput> {
    return new Promise((resolve, reject) => {
      const child = spawn("git", args, {
        cwd,
        env: buildEnv([...FIXED_CONFIG, ...config]),
        stdio: ["ignore", "pipe", "pipe"],
      });

      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      let timedOut = false;
      let stderr = "";

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, this.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (truncated) {
          return;
        }
        chunks.push(chunk.subarray(0, maxBytes - size));
        size += chunk.length;
        if (size > maxBytes) {
          truncated = true;
          child.kill("SIGKILL");
        }
      });

      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        stderr = (stderr + text).slice(0, MAX_STDERR_CHARS);
      });

      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });

      child.on("close", (code) => {
        clearTimeout(timer);

        if (!truncated && timedOut) {
          reject(new GitTimeoutError());
          return;
        }
        if (!truncated && code !== 0 && !okCodes.includes(code ?? -1)) {
          // It has absolute paths, so it must only reach the console (see error.middleware.ts)
          reject(new Error(`git ${args[0]} failed with code ${code}: ${stderr.trim()}`));
          return;
        }
        resolve({ stdout: Buffer.concat(chunks), code, truncated });
      });
    });
  }
}

function buildEnv(config: [string, string][]): NodeJS.ProcessEnv {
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

  // Same as "git -c key=value", but it also works for keys with "=" in them
  env.GIT_CONFIG_COUNT = String(config.length);
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });

  return env;
}
