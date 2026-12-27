export type Device = {
  name: string;
  // SHA-256 of the device key, in hex. The key itself is never stored.
  keyHash: string;
  // Without it, the device can only read
  write?: boolean;
}
