import type { DeviceCommit } from "#contexts/repos/domain/device-commit.entity.js";

export interface DeviceCommitRepository {
  add(commit: DeviceCommit): void;
  // The newest first
  findLast(count: number): DeviceCommit[];
}
