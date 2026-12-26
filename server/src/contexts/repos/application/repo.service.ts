import type { ChangedFile, RepoStatus } from "#contexts/repos/domain/changed-file.entity.js";
import type { Repo, RepoList, RepoLocation } from "#contexts/repos/domain/repo.entity.js";
import { GitTimeoutError, RepoNotFoundError } from "#contexts/repos/domain/repo.errors.js";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";
import type { StatusEntry } from "#contexts/repos/infrastructure/status-parser.js";

const MAX_REPOS = 200;
// How many repos are asked for their branch at the same time
const BATCH_SIZE = 8;
const MAX_FILES = 200;
// Very long paths could make a big response even with few files
const MAX_FILES_BYTES = 64 * 1024;

export class RepoService {
  constructor(private locationRepository: RepoLocationRepository, private gitClient: GitClient) {}

  async findAll(): Promise<RepoList> {
    const locations = await this.locationRepository.findAll();
    const repos: Repo[] = [];

    for (let i = 0; i < Math.min(locations.length, MAX_REPOS); i += BATCH_SIZE) {
      const batch = locations.slice(i, Math.min(i + BATCH_SIZE, MAX_REPOS));
      const results = await Promise.all(batch.map((location) => this.describe(location)));
      repos.push(...results.filter((repo) => repo !== null));
    }

    return { repos, truncated: locations.length > MAX_REPOS };
  }

  async getStatus(id: string): Promise<RepoStatus> {
    const { path } = await this.findLocation(id);
    const { branch, entries, truncated } = await this.gitClient.getStatus(path);

    const files: ChangedFile[] = [];
    let bytes = 0;
    for (const entry of entries.slice(0, MAX_FILES)) {
      const file = toChangedFile(entry);
      bytes += Buffer.byteLength(JSON.stringify(file));
      if (bytes > MAX_FILES_BYTES) {
        break;
      }
      files.push(file);
    }

    return { branch, files, total: entries.length, truncated: truncated || files.length < entries.length };
  }

  private async findLocation(id: string): Promise<RepoLocation> {
    const location = await this.locationRepository.findById(id);
    // The folder could have been deleted or replaced after the search
    if (!location || !(await this.isReadable(location))) {
      throw new RepoNotFoundError();
    }

    return location;
  }

  private async isReadable({ name, path }: RepoLocation): Promise<boolean> {
    try {
      return await this.gitClient.isRepoRoot(path);
    } catch (error) {
      if (error instanceof GitTimeoutError) {
        throw error;
      }
      console.warn(`Can't read repo ${name}: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  }

  // Returns null if git can't read the repo, so that one broken repo doesn't hide the rest
  private async describe({ id, name, path }: RepoLocation): Promise<Repo | null> {
    try {
      if (!(await this.gitClient.isRepoRoot(path))) {
        return null;
      }
      return { id, name, branch: await this.gitClient.getBranch(path) };
    } catch (error) {
      console.warn(`Skipping repo ${name}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }
}

function toChangedFile({ path, staged, unstaged }: StatusEntry): ChangedFile {
  const oldPath = staged?.oldPath ?? unstaged?.oldPath;

  return {
    path,
    // Only set the key when it comes, because of exactOptionalPropertyTypes
    ...(oldPath !== undefined && { oldPath }),
    staged: staged?.state ?? null,
    unstaged: unstaged?.state ?? null,
  };
}
