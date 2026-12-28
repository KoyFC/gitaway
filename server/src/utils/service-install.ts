import { fileURLToPath } from "node:url";
import { install } from "#utils/service.js";

// Installs or updates gitaway as a service. Run it with: npm run service:install

try {
  // From dist/utils
  await install({ source: fileURLToPath(new URL("../../", import.meta.url)) });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
