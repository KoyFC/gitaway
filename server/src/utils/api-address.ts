import { readPort } from "#utils/config.js";

// Where the API listens, for the server and for what checks it before starting it
export function getApiAddress(): { host: string; port: number } {
  return { host: process.env.GITAWAY_HOST ?? "127.0.0.1", port: readPort("GITAWAY_PORT", 8420) };
}

export function getPortInUseMessage(port: number): string {
  return `Port ${port} is in use. If gitaway runs as a service, stop it with: systemctl --user stop gitaway`;
}
