import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { RepoLocation } from "#contexts/repos/domain/repo.entity.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";

const MAX_DEPTH = 4;
const SKIPPED_FOLDERS = new Set([".git", "node_modules"]);

// Looks for repos inside the authorized folders, repos inside other repos included
export class RepoLocationFilesystemRepository implements RepoLocationRepository {
  // The last search, so that asking for one repo doesn't walk every folder again
  private locations = new Map<string, RepoLocation>();

  constructor(private roots: string[]) {}

  async findAll(): Promise<RepoLocation[]> {
    const byPath = new Map<string, RepoLocation>();
    for (const root of this.roots) {
      for (const path of await findRepoPaths(root)) {
        // One root can be inside another
        if (!byPath.has(path)) {
          byPath.set(path, toLocation(root, path));
        }
      }
    }

    const locations = [...byPath.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
    this.locations = new Map(locations.map((location) => [location.id, location]));

    return locations;
  }

  // The id is only looked up, never turned into a path
  async findById(id: string): Promise<RepoLocation | null> {
    if (!this.locations.has(id)) {
      await this.findAll();
    }
    return this.locations.get(id) ?? null;
  }
}

function toLocation(root: string, path: string): RepoLocation {
  const relativePath = relative(root, path);

  return {
    id: createHash("sha256").update(`${root}\0${relativePath}`).digest("hex").slice(0, 12),
    name: relativePath || basename(root),
    path,
  };
}

async function findRepoPaths(folder: string, depth = 0): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    // Folders we can't read are not worth failing the whole search
    return [];
  }

  // .git is a file in submodules and worktrees. A symbolic link is neither.
  const isRepo = entries.some((entry) => entry.name === ".git" && (entry.isDirectory() || entry.isFile()));
  const paths = isRepo ? [folder] : [];

  if (depth < MAX_DEPTH) {
    for (const entry of entries) {
      // isDirectory() is false for symbolic links, so they are never followed
      if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) {
        paths.push(...(await findRepoPaths(join(folder, entry.name), depth + 1)));
      }
    }
  }

  return paths;
}
