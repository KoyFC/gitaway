import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { ParsedStatus, StatusEntry } from "#contexts/repos/infrastructure/status-parser.js";

// What changes when a file is written, replaced or gets other permissions. Symbolic
// links are not followed. null if it's not there or can't be seen.
export async function getFileStat(path: string, filePath: string): Promise<string[] | null> {
  try {
    const { mode, size, mtimeNs, ctimeNs, ino } = await lstat(join(path, filePath), { bigint: true });
    return [mode, size, mtimeNs, ctimeNs, ino].map(String);
  } catch {
    return null;
  }
}

// Changes when anything that was seen of the file does. The path makes it unique.
export function getFileVersion({ path, objects, staged, unstaged }: StatusEntry, stat: string[] | null): string {
  return hash([path, objects, staged, unstaged, stat], 16);
}

// Changes when the place where a commit would go does
export function getSnapshot({ head, branch }: ParsedStatus): string {
  return hash([head, branch], 32);
}

function hash(value: unknown, length: number): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);
}
