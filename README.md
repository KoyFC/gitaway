# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

You can view the changes in the repos of your PC on the 3DS, at home or away from it. The connection is encrypted with [Tailscale](https://tailscale.com). Everything is read-only for now.

- **Server:** lists repos, changed files and diffs.
- **3DS client:** shows them, with colors for the added and removed lines.

## Platforms

- **Current:** Nintendo 3DS.
- **Planned:** Switch, phone, tablet and PC.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Requirements

- **Server:** Node 24 or later, npm and git.
- **3DS client:** devkitPro with devkitARM, libctru, citro2d, citro3d and the 3DS tools, with the `DEVKITPRO` and `DEVKITARM` variables set. The first build also needs git, curl, CMake and Internet access, to download [its libraries](#libraries-of-the-3ds-client).
- **Connection:** a Tailscale account, with Tailscale running on the PC.

## Commands

Server, from `server/`:

```bash
npm ci         # install dependencies
npm run dev    # run with auto-restart
npm test       # type-check and run the tests
npm run check  # type-check only
npm run device:add -- <name>  # create the key of a device
npm run build  # compile to dist/
npm start      # run the compiled code
```

The server needs a config file to start: see [Configuration](#configuration).

3DS client, from `3ds/`:

```bash
make        # build gitaway.3dsx
make test   # test on the PC the code that does not need a console (uses g++)
make clean  # remove build output
```

## Configuration

The config is in `~/.config/gitaway/config.json`, outside the repo so that it cannot be committed. Set `GITAWAY_CONFIG` to use another path.

1. From `server/`, create the key of your device. This also creates the file:

   ```bash
   npm run device:add -- 3ds
   ```

   The key is shown only once: the file only stores its hash.

2. Add the folders with your repos to `roots`, as absolute paths:

   ```json
   {
     "roots": ["/home/you/projects"],
     "devices": [{ "name": "3ds", "keyHash": "..." }]
   }
   ```

3. Start the server with `npm run dev`, or with `npm run build` and `npm start`.

Restart the server after any change to the file. To revoke a key, delete its device from `devices` and restart.

Repos are searched up to 4 levels below each root, including the ones inside other repos. Symbolic links and `node_modules` are skipped.

The server listens on `127.0.0.1:8420`, so only the PC itself can reach it, and Tailscale brings the connections of the 3DS there. Leave it like that: with `GITAWAY_HOST` on any other address, the key and your code travel unencrypted. `GITAWAY_PORT` changes the port.

## Using the 3DS client

You need a 3DS that can run homebrew. The console joins your Tailscale network as one more device, so it works at home and on any other Wi-Fi without changing anything. No port is opened in the router.

### Tailscale

1. In the [access controls](https://console.tailscale.com/admin/acls/file), create a tag for the console and let it reach only gitaway on your PC. `100.64.0.1` is the Tailscale address of the PC (`tailscale ip -4`):

   ```json
   {
     "tagOwners": { "tag:gitaway": ["autogroup:admin"] },
     "grants": [
       { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
       { "src": ["tag:gitaway"], "dst": ["100.64.0.1"], "ip": ["tcp:8420"] }
     ]
   }
   ```

   The first grant is for your own devices: keep the ones that you already have. Without the default "allow everything" rule, the console can't reach anything else in your network.
2. In [Keys](https://console.tailscale.com/admin/settings/keys), generate an auth key that is **not reusable** and **not ephemeral**, with the tag `tag:gitaway`. Devices with a tag don't expire, so this is done only once.

### On the PC

1. Follow [Configuration](#configuration) to create a key for the 3DS and choose your folders.
2. Start the server from `server/`, with `npm run dev` or `npm start`.
3. Let Tailscale pass its connections to the server. This is kept after restarting the PC:

   ```bash
   sudo tailscale serve --bg --tcp=8420 tcp://localhost:8420
   ```

   To undo it: `sudo tailscale serve --tcp=8420 off`.

The PC has to be on and not sleeping. Don't use `tailscale funnel`, which would open the server to the whole Internet.

### On the SD card

1. Copy `3ds/gitaway.3dsx` to `/3ds/gitaway/gitaway.3dsx`.
2. Create `/3ds/gitaway/config.txt` with the Tailscale address of the PC and the two keys:

   ```ini
   # The port is optional: 8420 by default
   server=100.64.0.1:8420
   key=<device key>
   tailscale_key=<auth key>
   ```

   `server` must be an IPv4 address, not a name. The app never shows the address or the keys on screen.
3. Open gitaway from the Homebrew Launcher. When it shows your repos, delete the `tailscale_key` line: the console already has its own identity, in `tailscale.state`.

### If you lose the console

The SD card has the key of the device and the identity of the console, both unencrypted. Whoever has them can read your repos while the PC is on, so revoke both:

1. In [Machines](https://console.tailscale.com/admin/machines), remove `gitaway-3ds`. It can't reach the PC any more.
2. Delete the device from `~/.config/gitaway/config.json` and restart the server.

To use it again, or another console, delete `/3ds/gitaway/tailscale.state` and repeat the steps with new keys.

### What is exposed

- **To the Internet:** nothing. The server is only in your Tailscale network.
- **To the devices of your network that the rules allow:** without a key, only `/api/health`, which just says that it works, and errors. After several wrong keys, the next ones are rejected for a while, and only the right key is accepted. The size and the duration of the requests are limited.
- **To Tailscale:** the names, addresses and connection times of your devices. The content is encrypted between the 3DS and the PC, also when it goes through one of its relays.

The app writes the key only in a connection that is already open inside the encrypted tunnel, so it is never sent to another address, or if the console was removed from the network.

### Without Tailscale

At home, the console can also connect directly to the PC, but **nothing is encrypted**: anyone in the same network could read the key and your code. If you accept it, start the server with `GITAWAY_HOST=<address of the PC>`, and use that address with `allow_http=yes` in `config.txt`. It only works with private addresses (`10.x.x.x`, `172.16.x.x` to `172.31.x.x` and `192.168.x.x`).

### Controls

| Button | Lists | Diff |
| --- | --- | --- |
| D-pad | Move | Scroll |
| Circle pad | Move | Scroll faster |
| L / R | Previous / next page | Previous / next page |
| A | Open | |
| B | Back, or cancel while loading | Back |
| X | Reload, or try again after an error | Same |
| Y | | Switch between staged and not staged |
| START | Exit | Exit |

You can also touch a row to select it, and touch it again to open it.

The list of files and the diff reload by themselves every 5 seconds, without losing your place. On a slow network, or after an error, they wait longer, up to a minute. The list of repos only reloads with X.

In the list of files, the green letter is what is staged and the orange one is what is not. They are the same letters as in `git status --short`. If a file has both, what is not staged opens first.

### Limits

- The Tailscale library of the console is a young unofficial project. It is not made or reviewed by Tailscale.
- Joining the network takes a few seconds each time the app is opened. Networks that need a web page to log in don't work.
- Very big diffs and lines are cut by the server, and the app shows a warning.
- Characters that are not in the font of the console, such as emojis, are shown as a replacement symbol.
- Control characters are shown like in git: `^M` at the end of a line is a Windows line ending.

### Libraries of the 3DS client

`make` downloads fixed versions of them, checks their content and builds them in `3ds/deps/`. If you share `gitaway.3dsx`, include their licenses.

| Library | Use | License |
| --- | --- | --- |
| [libts3ds](https://github.com/cadl/libts3ds), with the changes in `3ds/libts3ds/gitaway.patch` | Tailscale | MIT |
| [WireGuard for lwIP](https://github.com/smartalock/wireguard-lwip) and [lwIP](https://github.com/lwip-tcpip/lwip), in libts3ds | Encrypted tunnel | BSD-3-Clause |
| [cJSON](https://github.com/DaveGamble/cJSON), in libts3ds | Messages of Tailscale | MIT |
| [Mbed TLS](https://github.com/Mbed-TLS/mbedtls) 4.1 LTS | Connection to the relays | Apache-2.0 |

The changes to libts3ds let every wait be cancelled, verify the relays with the current Mbed TLS, take the time from Tailscale and use the relay of the PC.

## API

Every route except `/api/health` needs the header `Authorization: Bearer <key>`. All the examples use these variables:

```bash
GITAWAY=http://127.0.0.1:8420
read -rs KEY  # paste the key and press Enter
```

Errors are always `{ "message": "..." }`:

| Status | Meaning |
| --- | --- |
| 400 | A parameter is missing or not valid |
| 401 | The key is missing or wrong |
| 404 | The repo does not exist, or the file has no changes of that kind |
| 429 | Too many requests with a wrong key. See `Retry-After` |
| 504 | Git took more than 10 seconds |

### `GET /api/health`

```bash
curl "$GITAWAY/api/health"
```

### `GET /api/repos`

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/repos"
```

```json
{ "repos": [{ "id": "3f9a1c0b72de", "name": "gitaway", "branch": "main" }], "truncated": false }
```

- `id`: identifies the repo in the other routes. It does not change unless the repo or its root is moved.
- `name`: path from the root.
- `branch`: `null` with a detached HEAD.

Repos that git cannot read are left out. The limit is 200 repos.

### `GET /api/status`

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/status?repo=<id>"
```

```json
{
  "branch": "main",
  "files": [
    { "path": "a.ts", "staged": "modified", "unstaged": "modified" },
    { "path": "c.ts", "oldPath": "b.ts", "staged": "renamed", "unstaged": null },
    { "path": "notes.txt", "staged": null, "unstaged": "untracked" }
  ],
  "total": 3,
  "truncated": false
}
```

`staged` and `unstaged` can be `added`, `modified`, `deleted`, `renamed`, `typechange` or `null`. `unstaged` can also be `untracked` or `conflicted`.

The limit is 200 files or 64 KiB. `total` also counts the files left out.

### `GET /api/diff`

```bash
curl -G -H "Authorization: Bearer $KEY" "$GITAWAY/api/diff" \
  --data-urlencode "repo=<id>" \
  --data-urlencode "path=src/a file.ts" \
  --data-urlencode "staged=false"
```

```json
{
  "path": "src/a file.ts",
  "status": "modified",
  "kind": "text",
  "patch": "@@ -1 +1 @@\n-one\n+two\n",
  "truncated": false
}
```

- `path`: exactly as in `/api/status`. Only changed files can be read.
- `staged`: `true` or `false` (default), to choose which of the two sides to see.
- `oldPath`: only in renamed files.
- `kind`: `text`, `binary`, `symlink`, `submodule` (any repo inside the repo) or `conflict`. Only `text` has a `patch`; the rest have `null`.
- `patch`: unified diff from the first `@@`. It is empty if the content did not change, as in a pure rename.

The limits are 64 KiB per patch and 1000 characters per line. Files over 16 MiB are reported as `binary`.

### Good to know

- Ignored files, such as a `.env` in `.gitignore`, are never shown. An untracked file that is not ignored is.
- Git runs without external diffs, converters or filters. With Git LFS, some files may appear as modified when they are not.

## Similar projects

- [Pocket Diff](https://github.com/hideuch/pocket-diff): views the PC's git diffs in a phone browser over Tailscale. gitaway differs in that its client is a 3DS app and in that, as a goal, it will also support editing files and running git operations.

## License

[MIT](LICENSE)
