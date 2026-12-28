import { createInterface } from "node:readline/promises";
import { openFromCommand, uninstall } from "#utils/service.js";

// The command "gitaway" of an installed server. Everything is imported at the start, as "uninstall"
// removes the folder that it runs from.

const [command, ...rest] = process.argv.slice(2);

async function confirm(question: string): Promise<boolean> {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await reader.question(`${question} [y/N] `)).trim());
  } finally {
    reader.close();
  }
}

try {
  if (command === undefined) {
    process.exitCode = await openFromCommand({ isTty: process.stdout.isTTY === true });
  } else if (command === "uninstall" && rest.length === 0) {
    await uninstall({ ...(process.stdin.isTTY && process.stdout.isTTY && { confirm }) });
  } else {
    console.error("Usage: gitaway            open the page\n       gitaway uninstall  remove the service and the program");
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
