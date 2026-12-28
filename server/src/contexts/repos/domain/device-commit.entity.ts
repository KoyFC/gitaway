// A commit that a device made, as it is kept in the history
export type DeviceCommit = {
  // When it was made, in ISO 8601
  date: string;
  device: string;
  repo: string;
  branch: string;
  // The full one
  hash: string;
  // The first line of the message
  title: string;
}
