import type { FileState } from "#contexts/repos/domain/changed-file.entity.js";

// One side of a file: what is staged, or what is not
export type Change = {
  state: FileState;
  oldPath?: string;
  // Untracked files are always "file" here, because git doesn't say what they are
  type: "file" | "symlink" | "submodule";
}

// What git has for a tracked file, in HEAD and in the index
export type EntryObjects = {
  codes: string;
  headMode: string;
  indexMode: string;
  headOid: string;
  indexOid: string;
}

export type StatusEntry = {
  path: string;
  staged: Change | null;
  unstaged: Change | null;
  // null for untracked and conflicted files
  objects: EntryObjects | null;
}

export type ParsedStatus = {
  // The commit that is checked out, or null without commits
  head: string | null;
  branch: string | null;
  entries: StatusEntry[];
  // Two names that are not UTF-8 can be decoded the same, and then one hides the other
  hasRepeatedPaths: boolean;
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

  let head: string | null = null;
  let branch: string | null = null;
  const entries = new Map<string, StatusEntry>();
  let hasRepeatedPaths = false;
  // For the lines of tracked files, where git names each path only once
  const add = (entry: StatusEntry) => {
    hasRepeatedPaths ||= entries.has(entry.path);
    entries.set(entry.path, entry);
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";

    if (token.startsWith("# branch.oid ")) {
      const oid = token.slice("# branch.oid ".length);
      head = oid === "(initial)" ? null : oid;
    } else if (token.startsWith("# branch.head ")) {
      const name = token.slice("# branch.head ".length);
      branch = name === "(detached)" ? null : name;
    } else if (token.startsWith("1 ")) {
      const { fields, path } = splitFields(token, 8);
      add(parseChanged(path, fields));
    } else if (token.startsWith("2 ")) {
      // The old path is in its own token
      const oldPath = tokens[++i];
      if (oldPath === undefined) {
        break;
      }
      const { fields, path } = splitFields(token, 9);
      add(parseChanged(path, fields, oldPath));
    } else if (token.startsWith("u ")) {
      const { path } = splitFields(token, 10);
      add({ path, staged: null, unstaged: { state: "conflicted", type: "file" }, objects: null });
    } else if (token.startsWith("? ")) {
      const path = token.slice(2);
      // A file deleted only from the index appears twice: as deleted and as untracked
      const { staged = null, objects = null } = entries.get(path) ?? {};
      entries.set(path, { path, staged, unstaged: { state: "untracked", type: "file" }, objects });
    }
  }

  return { head, branch, entries: [...entries.values()], hasRepeatedPaths };
}

function splitFields(token: string, count: number): { fields: string[]; path: string } {
  const parts = token.split(" ");

  return { fields: parts.slice(0, count), path: parts.slice(count).join(" ") };
}

// Fields: <type> <XY> <sub> <mode in HEAD> <mode in index> <mode in worktree>
// <object in HEAD> <object in index>
function parseChanged(path: string, fields: string[], oldPath?: string): StatusEntry {
  const [, codes = "..", , headMode = "", indexMode = "", worktreeMode = "", headOid = "", indexOid = ""] = fields;

  return {
    path,
    staged: parseChange(codes.charAt(0), [headMode, indexMode], oldPath),
    unstaged: parseChange(codes.charAt(1), [indexMode, worktreeMode], oldPath),
    objects: { codes, headMode, indexMode, headOid, indexOid },
  };
}

function parseChange(code: string, modes: string[], oldPath?: string): Change | null {
  if (code === ".") {
    return null;
  }

  const change: Change = { state: STATES[code] ?? "modified", type: "file" };
  // A link replaced by a repo has both, and it must be treated as a repo
  if (modes.includes(SUBMODULE_MODE)) {
    change.type = "submodule";
  } else if (modes.includes(SYMLINK_MODE)) {
    change.type = "symlink";
  }
  // In "RM" only the staged side is a rename
  if (change.state === "renamed" && oldPath !== undefined) {
    change.oldPath = oldPath;
  }

  return change;
}
