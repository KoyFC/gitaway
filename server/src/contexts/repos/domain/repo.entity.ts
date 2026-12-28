export type Repo = {
  id: string;
  // Path from its root folder, because several repos can share the folder name
  name: string;
  // null with a detached HEAD
  branch: string | null;
  // If the device that asks can commit in it
  canWrite: boolean;
}

export type RepoList = {
  repos: Repo[];
  truncated: boolean;
}

// Where a repo is on disk. The path is absolute, so it must never reach the client.
export type RepoLocation = {
  id: string;
  name: string;
  path: string;
  // The configured folder where it was found
  root: string;
}
