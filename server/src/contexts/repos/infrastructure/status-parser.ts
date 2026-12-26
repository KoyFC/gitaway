import type { FileState } from "#contexts/repos/domain/changed-file.entity.js";

// One side of a file: what is staged, or what is not
export type Change = {
  state: FileState;
  oldPath?: string;
  // Untracked files are always "file" here, because git doesn't say what they are
  type: "file" | "symlink" | "submodule";
}

export type StatusEntry = {
  path: string;
  staged: Change | null;
  unstaged: Change | null;
}

export type ParsedStatus = {
  branch: string | null;
  entries: StatusEntry[];
}

const STATES: Record<string, FileState> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  T: "typechange",
};
const SYMLINK_MODE = "120000";
const SUBMODULE_MODE = "160000";

// Parses "git status --porcelain=v2 --branch -z". Fields are separated by spaces
// and the path is always the last one, so it can have spaces too.
// Format: https://git-scm.com/docs/git-status#_porcelain_format_version_2
export function parseStatus(output: Buffer): ParsedStatus {
  const tokens = output.toString("utf8").split("\0");
  // Every entry ends with NUL, so what comes after the last one is empty or was cut
  tokens.pop();

  let branch: string | null = null;
  const entries = new Map<string, StatusEntry>();

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";

    if (token.startsWith("# branch.head ")) {
      const head = token.slice("# branch.head ".length);
      branch = head === "(detached)" ? null : head;
    } else if (token.startsWith("1 ")) {
      const { fields, path } = splitFields(token, 8);
      entries.set(path, parseChanged(path, fields));
    } else if (token.startsWith("2 ")) {
      // The old path is in its own token
      const oldPath = tokens[++i];
      if (oldPath === undefined) {
        break;
      }
      const { fields, path } = splitFields(token, 9);
      entries.set(path, parseChanged(path, fields, oldPath));
    } else if (token.startsWith("u ")) {
      const { path } = splitFields(token, 10);
      entries.set(path, { path, staged: null, unstaged: { state: "conflicted", type: "file" } });
    } else if (token.startsWith("? ")) {
      const path = token.slice(2);
      // A file deleted only from the index appears twice: as deleted and as untracked
      const staged = entries.get(path)?.staged ?? null;
      entries.set(path, { path, staged, unstaged: { state: "untracked", type: "file" } });
    }
  }

  return { branch, entries: [...entries.values()] };
}

function splitFields(token: string, count: number): { fields: string[]; path: string } {
  const parts = token.split(" ");

  return { fields: parts.slice(0, count), path: parts.slice(count).join(" ") };
}

// Fields: <type> <XY> <sub> <mode in HEAD> <mode in index> <mode in worktree> ...
function parseChanged(path: string, fields: string[], oldPath?: string): StatusEntry {
  const [, codes = "..", , headMode = "", indexMode = "", worktreeMode = ""] = fields;

  return {
    path,
    staged: parseChange(codes.charAt(0), [headMode, indexMode], oldPath),
    unstaged: parseChange(codes.charAt(1), [indexMode, worktreeMode], oldPath),
  };
}

function parseChange(code: string, modes: string[], oldPath?: string): Change | null {
  if (code === ".") {
    return null;
  }

  const change: Change = { state: STATES[code] ?? "modified", type: "file" };
  if (modes.includes(SYMLINK_MODE)) {
    change.type = "symlink";
  } else if (modes.includes(SUBMODULE_MODE)) {
    change.type = "submodule";
  }
  // In "RM" only the staged side is a rename
  if (change.state === "renamed" && oldPath !== undefined) {
    change.oldPath = oldPath;
  }

  return change;
}
