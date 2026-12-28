// The files that the installer writes, each one with the escaping of its own format

// What says that a file is ours, so that it can be replaced or removed
export const MARKER = "Created by gitaway";

export type Unit = {
  node: string;
  script: string;
  // Folders of the PATH of the service
  path: string[];
  // Other variables of the service
  env: Record<string, string>;
};

// For systemd. It is only used with the folders of one user.
export function getUnit({ node, script, path, env }: Unit): string {
  // systemd refuses these in the program of ExecStart, however they are written
  if (/["'\\]/.test(node)) {
    throw new Error(`systemd can't run a program with quotes or backslashes in its path: ${node}`);
  }
  if (path.some((folder) => folder.includes(":"))) {
    throw new Error("A folder with a colon in its name can't be in the PATH of the service");
  }
  const variables = Object.entries({ PATH: path.join(":"), ...env })
    .map(([name, value]) => `Environment=${quoteUnit(`${name}=${checkLine(value)}`)}`);

  return `# ${MARKER}
[Unit]
Description=gitaway server
StartLimitIntervalSec=0

[Service]
ExecStart=${quoteUnit(checkLine(node))} ${quoteUnit(checkLine(script).replaceAll("$", "$$$$"))}
Environment=NODE_ENV=production
${variables.join("\n")}
Restart=on-failure
RestartSec=10
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=default.target
`;
}

// The variable that getUnit wrote, or undefined
export function readUnitVariable(unit: string, name: string): string | undefined {
  const value = new RegExp(`^Environment="${name}=(.*)"$`, "m").exec(unit)?.[1];
  return value?.replaceAll("%%", "%").replace(/\\(.)/g, "$1");
}

// The command "gitaway"
export function getLauncher(node: string, cli: string): string {
  return `#!/bin/sh
# ${MARKER}
exec ${quoteShell(checkLine(node))} ${quoteShell(checkLine(cli))} "$@"
`;
}

// The entry of the menu of applications
export function getDesktopEntry(launcher: string): string {
  // The specification does not allow it in the path of the program
  if (checkLine(launcher).includes("=")) {
    throw new Error(`The menu of applications can't run a program with "=" in its path: ${launcher}`);
  }
  // First the quoting of the arguments of Exec, then the one of any value of the file
  const argument = launcher.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%");

  return `# ${MARKER}
[Desktop Entry]
Type=Application
Name=gitaway
Comment=Open the page of the gitaway server
Icon=network-server
Exec="${argument}"
Terminal=false
Categories=Development;
`;
}

// A line break would end the line, and add others to the file
function checkLine(value: string): string {
  if (/[\n\r\0]/.test(value)) {
    throw new Error(`A path with a line break can't be used: ${JSON.stringify(value)}`);
  }
  return value;
}

// In double quotes, where "%" starts a specifier
function quoteUnit(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&").replaceAll("%", "%%")}"`;
}

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
