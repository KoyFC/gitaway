import type { Repo, RepoList, RepoLocation } from "#contexts/repos/domain/repo.entity.js";
import type { GitClient } from "#contexts/repos/infrastructure/git.client.js";
import type { RepoLocationRepository } from "#contexts/repos/infrastructure/repo-location.repository.contract.js";

const MAX_REPOS = 200;
// How many repos are asked for their branch at the same time
const BATCH_SIZE = 8;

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
