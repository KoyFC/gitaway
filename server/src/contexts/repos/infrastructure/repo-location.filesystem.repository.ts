import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { RepoLocation } from "#contexts/repos/domain/repo.entity.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";

const MAX_DEPTH = 4;
const SKIPPED_FOLDERS = new Set([".git", "node_modules"]);

// Looks for repos inside the authorized folders, repos inside other repos included
export class RepoLocationFilesystemRepository implements RepoLocationRepository {
  // The last search, so that asking for one repo doesn't walk every folder again
  private locations = new Map<string, RepoLocation>();

  // Changes with the roots, so that a search of the old ones is thrown away
  private generation = 0;
  // Roots already said to be missing
  private missing = new Set<string>();

  constructor(private roots: string[]) {}

  setRoots(roots: string[]): void {
    this.roots = roots;
    this.locations = new Map();
    this.generation++;
    for (const root of this.missing) {
      if (!roots.includes(root)) {
        this.missing.delete(root);
      }
    }
  }

  async findAll(): Promise<RepoLocation[]> {
    for (;;) {
      const { generation, roots } = this;
      const byPath = new Map<string, RepoLocation>();
      const failed: string[] = [];
      for (const root of roots) {
        // Resolved in each search, as the folder can appear or change after starting
        const folder = await resolveFolder(root);
        if (folder === null) {
          failed.push(root);
          continue;
        }
        for (const path of await findRepoPaths(folder)) {
          // One root can be inside another
          if (!byPath.has(path)) {
            byPath.set(path, toLocation(root, folder, path));
          }
        }
      }
      if (generation !== this.generation) {
        continue;
      }
      this.reportMissing(roots, failed);

      const locations = [...byPath.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
      this.locations = new Map(locations.map((location) => [location.id, location]));

      return locations;
    }
  }

  // The id is only looked up, never turned into a path
  async findById(id: string): Promise<RepoLocation | null> {
    if (!this.locations.has(id)) {
      await this.findAll();
    }
    return this.locations.get(id) ?? null;
  }

  // Once, until the folder is fine again
  private reportMissing(roots: string[], failed: string[]): void {
    for (const root of roots) {
      if (!failed.includes(root)) {
        this.missing.delete(root);
      } else if (!this.missing.has(root)) {
        this.missing.add(root);
        console.warn(`Skipping a root that is not a folder: ${root}`);
      }
    }
  }
}

// The real path of a folder, or null if it is not one
async function resolveFolder(path: string): Promise<string | null> {
  try {
    const folder = await realpath(path);
    return (await stat(folder)).isDirectory() ? folder : null;
  } catch {
    return null;
  }
}

// The folder is where the root really is, which the id is made of
function toLocation(root: string, folder: string, path: string): RepoLocation {
  const relativePath = relative(folder, path);

  return {
    id: createHash("sha256").update(`${folder}\0${relativePath}`).digest("hex").slice(0, 12),
    name: relativePath || basename(folder),
    path,
    root,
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
