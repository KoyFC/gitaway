import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Helpers for the tests that need real git repos

export function createTempDir(): { path: string; remove: () => void } {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "gitaway-test-")));
  // Keeps the tests away from the git settings of whoever runs them
  process.env.HOME = path;
  process.env.XDG_CONFIG_HOME = path;

  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export class TestRepo {
  constructor(readonly path: string) {
    mkdirSync(path, { recursive: true });
    this.git("init", "-q", "-b", "main");
    this.git("config", "user.name", "Test");
    this.git("config", "user.email", "test@example.com");
  }

  git(...args: string[]): string {
    return execFileSync("git", args, { cwd: this.path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  }

  write(path: string, content: string | Buffer): void {
    const fullPath = join(this.path, path);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }

  commitAll(): void {
    this.git("add", "-A");
    this.git("commit", "-qm", "Test commit");
  }
}
