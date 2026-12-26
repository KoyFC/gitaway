import type { RepoLocation } from "#contexts/repos/domain/repo.entity.js";

export interface RepoLocationRepository {
  // Sorted by name
  findAll(): Promise<RepoLocation[]>;
  findById(id: string): Promise<RepoLocation | null>;
}
