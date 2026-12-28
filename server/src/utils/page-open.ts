import { readPort } from "#utils/config.js";
import { openPage } from "#utils/page-link.js";
import { PAGE_PORT } from "#utils/page-server.js";

// Opens the local page of the running server. Run it with: npm run page

try {
  await openPage({
    runtimeDir: process.env.XDG_RUNTIME_DIR,
    port: readPort("GITAWAY_PAGE_PORT", PAGE_PORT),
    isTty: process.stdout.isTTY === true,
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
