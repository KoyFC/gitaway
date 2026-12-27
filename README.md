# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

You can view the changes and the history of the repos of your PC on the 3DS, at home or away from it, and commit from it. The connection is encrypted with [Tailscale](https://tailscale.com). A device can only read until you [let it write](#letting-a-device-commit).

- **Server:** lists repos, changed files, diffs and past commits, and creates commits.
- **3DS client:** shows them, with colors for the added and removed lines, and lets you choose what goes in a commit.

Editing files is not possible yet.

## Platforms

- **Current:** Nintendo 3DS.
- **Planned:** Switch, phone, tablet and PC.

## Planned: a central server

Not built yet. The idea is that one computer that is always on, such as a mini PC, is the only one that the client connects to, and gives access to the repos of the others:

```text
3DS, phone...  --Tailscale-->  mini PC  --local network-->  laptop
                                        --local network-->  desktop
```

- Each computer keeps running its own server and is the only one that touches its repos. The central one passes the requests on, over an encrypted connection.
- The client needs one connection and one key, and only the central computer needs Tailscale.
- The central one remembers the last changes and history that it saw. When a computer is off, they can still be read, marked as old, but not committed.
- It could turn on a computer that is off, with Wake-on-LAN.
- It does not keep copies of the repos to commit on: the same work could then change in two places at once.
- It would have access to every computer, and a copy of part of the code, so it is the one to protect the most.

## Planned: a service with a web page

Not built yet. The idea is to install the server once and set it up without editing files, as [Sunshine](https://github.com/LizardByte/Sunshine) does. Linux first.

1. **Start by itself:** a systemd service of the user, not of root, so that it uses the same git settings and keys.
2. **A local web page:**
   - The devices, with a switch to let each one commit, and another to revoke it.
   - The folders, and in which repos each device can commit.
   - The access from the local network, and the last commits made from a device.
3. **Pairing with a PIN:** the client shows it and it is typed in the web page, instead of copying keys to the SD card.
4. **Maybe later:** a tray icon to see if it is running and open the page, and a package that does not need Node installed.

The web page can give write permission, so only the PC itself can open it. A computer without a screen needs another safe way in, still to be decided. A full native interface is not planned, as it would repeat the web page.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Requirements

- **Server:** Node 24 or later, npm and git. Committing needs a git with `git hook list` (tested with 2.56.1): with an older one, the app says to update git.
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

### Letting a device commit

A new device can only read. To let it commit, add `"write": true` to it and restart the server:

```json
{ "name": "3ds", "keyHash": "...", "write": true }
```

It applies to **every repo under `roots`**. To take it back, delete `"write": true` (or set it to `false`) and restart. Read [If you lose the console](#if-you-lose-the-console) before turning it on.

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

1. Copy `3ds/gitaway.3dsx` to `/3ds/gitaway.3dsx`.
2. Create the folder `/3ds/gitaway/` and in it `config.txt`, with the Tailscale address of the PC and the two keys:

   ```ini
   # The port is optional: 8420 by default
   server=100.64.0.1:8420
   key=<device key>
   tailscale_key=<auth key>
   ```

   `server` must be an IPv4 address, not a name. The app never shows the address or the keys on screen.
3. Open gitaway from the Homebrew Launcher, and press A on your PC in the list of computers. When it shows your repos, delete the `tailscale_key` line: the console already has its own identity, in `tailscale.state`.

### Several computers

The app can keep up to 8, and you choose one when you open it. Give each one its own block, which starts with `computer=` and the name to show:

```ini
tailscale_key=<auth key>

computer=Desktop
key=<device key of Desktop>
server=100.64.0.1:8420

computer=Laptop
key=<device key of Laptop>
server=100.64.0.2:8420
```

- A name has up to 32 characters, and two computers can't share a name or a key.
- In a block, `server` is optional. A computer without it is only reached where the console finds it in the local network.
- With blocks, every `server`, `key` and `allow_http` line goes below a `computer` line. A file without them is one computer, named "PC".
- Each computer needs its own [server](#configuration), its own key (run `device:add` on it) and, over Tailscale, its own `tailscale serve`. Add its address to the grant of the console too: `"dst": ["100.64.0.1", "100.64.0.2"]`.
- The key of a computer is only sent to that one. Choosing another one with Tailscale joins the network again, which takes a few seconds.

### If you lose the console

The SD card has the keys of the device and the identity of the console, all unencrypted. Revoke them:

1. First the keys: on **each computer** of `config.txt`, delete the device from `~/.config/gitaway/config.json` and restart the server.
2. Then the console: in [Machines](https://console.tailscale.com/admin/machines), remove `gitaway-3ds`. It can't reach your computers any more.

To use it again, or another console, delete `/3ds/gitaway/tailscale.state` and repeat the steps with new keys.

Until you revoke them, whoever has the SD card can, while the PC is on:

- **With any key, also a read-only one:** read the changes of your repos and the whole history of the branch that is checked out in each one, including what was merged into it. That includes passwords or keys that were committed once and deleted in a later commit.
- **With a key that can write:** also create commits with your name, from the changes that are already in your repos. They are signed if git signs your commits and the signing key is unlocked.

A key that can write can't edit files, push, discard your changes on the disk or run your git hooks. It can replace [a version that you had added with git](#how-a-commit-works).

### What is exposed

- **To the Internet:** nothing. The server is only in your Tailscale network.
- **To the devices of your network that the rules allow:** without a key, only `/api/health`, which just says that it works, and errors. After several wrong keys, the next ones are rejected for a while, and only the right key is accepted. The size and the duration of the requests are limited.
- **To Tailscale:** the names, addresses and connection times of your devices. The content is encrypted between the 3DS and the PC, also when it goes through one of its relays.

The app writes the key only in a connection that is already open inside the encrypted tunnel, so it is never sent to another address, or if the console was removed from the network.

### Without Tailscale

At home, the console can also connect directly to the PC, but **nothing is encrypted**: anyone in the same network could read the key and your code, and use the key, to commit too if it can write. If you accept it, start the server with `GITAWAY_HOST=<address of the PC>`, and use that address with `allow_http=yes` in `config.txt`. It only works with private addresses (`10.x.x.x`, `172.16.x.x` to `172.31.x.x` and `192.168.x.x`).

### Controls

The first screen is **Computers**, with the computers of `config.txt` in two parts:

- **Local network:** the ones that answer on this Wi-Fi, over an encrypted connection ("Encrypted"), and the ones whose `server` is used with `allow_http=yes` ("Not encrypted"). The app looks for them when it opens, only for the computers of `config.txt`, and only the ones with `lan` in their server config answer. That setup is not described here yet.
- **Tailscale:** the ones with a Tailscale address. The console joins the network only when you choose one of them.

Nothing connects until you choose one. The top screen says if the selected one is connected, or why it could not be.

| Button | Computers |
| --- | --- |
| D-pad or circle pad | Move |
| L / R | Page |
| A | Connect and show its repos |
| B | Cancel while it connects |
| X | Read `config.txt` again and search the local network again |

B in the list of repos goes back to the computers. What was loaded stays, so choosing the same one in the same way is immediate. There is no search in the background: after closing the lid or changing of Wi-Fi, press X. A search closes the connection and leaves Tailscale, so the next connection over it joins again. What you had checked, your messages and the commits without an answer are kept for each computer.

A repo has two tabs, **Changes** and **History**. Press L or R, or touch a tab, to change between them. Each one keeps its place.

In every screen, START exits. If you have a message that was not committed, or a commit whose result is not known, press it twice.

| Button | Repos | Changes | History | Files of a commit |
| --- | --- | --- | --- | --- |
| D-pad, up and down | Move | Move | Move | Move |
| D-pad, left and right | Page | Page | Page | Page |
| Circle pad | As the D-pad | Scroll the preview | As the D-pad | Scroll the preview |
| L / R | Page | Other tab | Other tab | |
| A | Open the repo | Open the diff | Open the commit | Open the diff |
| SELECT | | Check or uncheck (1) | | |
| Y | | Commit (1) | | |
| X | Reload | Reload | Reload | Reload |
| B | Back to the computers | Back to the repos | Back to the repos | Back to the history |

(1) Only for a device that [can commit](#letting-a-device-commit).

In Changes and in the files of a commit, the top screen shows a preview of the diff of the selected file, and A opens it in full screen. The preview arrives when you stop on a file, and in Changes it is loaded again when the file changes. The last ones are kept, up to 32 or 1 MiB, so going back to a file loads nothing. In the files of a commit, the first row is **Message**, which shows the message instead.

You can also touch a row to select it, and touch it again to open it. In Changes, touch the box of a file to check or uncheck it, or the first row to check or uncheck all of them.

While something loads, B cancels it. After an error, X tries again (in Computers, A does, and X reads `config.txt` and searches again), except when the server refuses a commit before the review ("Can't commit"): then B goes back.

In a diff:

| Button | Action |
| --- | --- |
| D-pad | Scroll |
| Circle pad | Scroll faster |
| L / R | Previous / next page |
| SELECT | Check or uncheck the file, only in a diff of Changes (1) |
| X | Reload |
| B | Back |

The list of changes and its diffs reload by themselves every 5 seconds, without losing your place. On a slow network, or after an error, they wait longer, up to a minute. The list of repos and the history only reload with X. The history also reloads when you come back to its tab after a new commit or a change of branch that the list of changes has seen.

The letters in the lists are: `A` added, `M` modified, `D` deleted, `R` renamed, `T` type changed, `U` conflicted and `?` untracked. The history shows the newest commits first, and asks for older ones as you move down. If that fails, press Down to try again. A title such as `feat(ui): ...` ([Conventional Commits](https://www.conventionalcommits.org)) is shown with its type in a colored badge, as in Desktop Plus, also when you review a commit; the message itself does not change.

### Committing

Check the files that you want and press Y. The server first says if the repo allows a commit. Then the keyboard opens for the message, and you get a review. If a message was already kept for that repo, the review opens directly, and Y edits it:

| Button | Review |
| --- | --- |
| A | Commit |
| Y | Edit the message |
| B | Back, keeping the message |

While it commits, B cancels. If the answer is lost, or you cancel after it was sent, the app asks the server to stop the commit if it has not been made yet, and to say if it was:

| Screen | Buttons |
| --- | --- |
| Committing | B: cancel |
| Checking | B: stop checking |
| Not known yet | X: check again. B: go back to the list; there, Y checks it again |
| Result | A or B: close it |

The app remembers an unanswered commit only while it is open. If you close it first, look at `git log` on the PC.

### How a commit works

- **What starts checked:** every file that can be committed. Your choice is kept, for each repo of each computer, while the app is open, and new files appear checked. There is one exception: after a list that was cut at 200 files, a file that was not in it appears unchecked if you had left any of that list unchecked, as it could have been hidden.
- **What goes in:** the last commit plus the checked files, each one as it is on the disk. Git still converts line endings as your settings say.
- **Unchecked files** are left as they are, also what git already had added for them. It does not go in the commit.
- **A file that was already staged** (with `git add`) goes in as it is on the disk. If the staged version was different, git's staging area is updated to match the commit, and the server prints the id of the replaced version:

  ```text
  Replacing the staged version of "src/a file.ts" in website: 19d9cc8584ac2c7dcf57d2680375e80f099dc481
  ```

  In that repo, `git cat-file -p <id>` shows it, so `git cat-file -p <id> > recovered.txt` saves it. Git removes unused content after a while, usually two weeks or more, so don't wait.
- **If something changed** since you saw it (a checked file, or the branch), the commit is not made. Check again.
- **The message** is kept as you write it, except for spaces and empty lines that git removes. Lines that start with `#` are kept.
- **Author and signature** come from your git settings. With `commit.gpgSign`, the commit is signed on the PC.
- The server never pushes. It prints each commit with the device that made it, and the reflog of the branch has a `commit (gitaway ...)` entry.

### Limits

- The Tailscale library of the console is a young unofficial project. It is not made or reviewed by Tailscale.
- Joining the network takes a few seconds when you first connect, and again when you choose another computer. Networks that need a web page to log in don't work.
- Very big diffs and lines are cut by the server, and the app shows a warning.
- Characters that are not in the font of the console, such as emojis, are shown as a replacement symbol.
- Control characters are shown like in git: `^M` at the end of a line is a Windows line ending.
- Only 200 files of a repo are listed (less with very long paths), and only listed files can be committed.
- The history lists up to 500 commits. A message is shown up to what fits on the top screen, and a commit lists up to 200 files.
- A message written on the console can have up to 500 characters. Messages are lost when the app closes, and so is what you had checked.
- A commit can't be changed or undone from the console.

A repo or a file can't be committed from the console in these cases. The app says why:

- The repo has one of these hooks: `pre-commit`, `prepare-commit-msg`, `commit-msg`, `post-commit`, `reference-transaction` or `post-index-change`. gitaway doesn't run hooks.
- A file uses a git filter, as with Git LFS.
- The commit has to be signed and git can't do it within 30 seconds, for example because the key asks for its password on the PC.
- The repo has a detached HEAD.
- A merge, rebase, cherry-pick or revert is in progress, or a merge or squash is waiting for its message.
- The repo has files with conflicts.
- A submodule, or any repo inside the repo.
- Another git is using the repo.
- Git has the only copy of a file: it was added and then deleted from the disk.
- A name that is not UTF-8.
- Git has no name or email to commit with.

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

Errors are `{ "message": "..." }`. Those of status 409, and the 403, also have a `code`.

| Status | Meaning |
| --- | --- |
| 400 | A parameter or the body is missing or not valid |
| 401 | The key is missing or wrong |
| 403 | The device can only read (`read-only`) |
| 404 | The repo, file or commit does not exist, or the route |
| 409 | The commit was not made. See [the codes](#codes-of-a-refused-commit) |
| 413 | The body is bigger than 32 KiB, sent in chunks, or in a request that can't have one |
| 429 | Too many requests with a wrong key. See `Retry-After` |
| 500 | Something failed on the server. The detail is only in its console |
| 503 | The server is busy with 4 requests. Try again |
| 504 | Git took too long |

Only `POST` requests have a body: a JSON object with `Content-Type: application/json`, of up to 32 KiB.

### `GET /api/health`

```bash
curl "$GITAWAY/api/health"
```

### `GET /api/repos`

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/repos"
```

```json
{ "repos": [{ "id": "90fbbc34e82a", "name": "website", "branch": "main" }], "truncated": false, "canWrite": true }
```

- `id`: identifies the repo in the other routes. It does not change unless the repo or its root is moved.
- `name`: path from the root.
- `branch`: `null` with a detached HEAD.
- `canWrite`: if this device can commit.

Repos that git cannot read are left out. The limit is 200 repos.

The next examples use the id of a repo:

```bash
ID=90fbbc34e82a
```

### `GET /api/status`

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/status?repo=$ID"
```

```json
{
  "branch": "main",
  "files": [
    { "path": "c.ts", "oldPath": "b.ts", "status": "renamed", "version": "e0a9db507b713b6b", "blocked": null },
    { "path": "src/a file.ts", "status": "modified", "version": "6bbf6f9d6113bf62", "blocked": null },
    { "path": "notes.txt", "status": "untracked", "version": "14777baca81af845", "blocked": null }
  ],
  "total": 3,
  "truncated": false,
  "snapshot": "0d6be46dff75c2317f88437283de7d25"
}
```

- `status`: compared with the last commit: `added`, `modified`, `deleted`, `renamed`, `typechange`, `untracked` or `conflicted`.
- `version`: changes when the file does. It is sent back to commit what was seen.
- `blocked`: `null` if the file can be committed. Otherwise `conflicts`, `not-supported`, `only-copy` or `filtered-file`.
- `snapshot`: the branch and its last commit, where a new commit would go.

The limit is 200 files or 64 KiB. `total` also counts the files left out.

### `GET /api/diff`

```bash
curl -G -H "Authorization: Bearer $KEY" "$GITAWAY/api/diff" \
  --data-urlencode "repo=$ID" \
  --data-urlencode "path=src/a file.ts"
```

```json
{
  "path": "src/a file.ts",
  "status": "modified",
  "version": "6bbf6f9d6113bf62",
  "kind": "text",
  "patch": "@@ -1 +1 @@\n-one\n+two\n",
  "truncated": false
}
```

- `path`: exactly as in `/api/status`. Only changed files can be read.
- `oldPath`: only in renamed files.
- `kind`: `text`, `binary`, `symlink`, `submodule` (any repo inside the repo) or `conflict`. Only `text` has a `patch`; the rest have `null`.
- `patch`: unified diff from the first `@@`. It is empty if the content did not change, as in a pure rename.

The limits are 64 KiB per patch and 1000 characters per line. Files over 16 MiB are reported as `binary`.

### `GET /api/commit`

Says if a commit can be made, before writing its message. Only for a device that can write.

```bash
SNAPSHOT=0d6be46dff75c2317f88437283de7d25  # from /api/status
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/commit?repo=$ID&snapshot=$SNAPSHOT"
```

```json
{ "branch": "main" }
```

### `POST /api/commit`

```bash
VERSION=6bbf6f9d6113bf62          # of each file, from /api/status
OPERATION=$(openssl rand -hex 16)  # a new one for each commit
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" "$GITAWAY/api/commit" \
  -d "{\"repo\":\"$ID\",\"snapshot\":\"$SNAPSHOT\",\"files\":[\"$VERSION\"],\"message\":\"Fix the greeting\",\"operation\":\"$OPERATION\"}"
```

With status 201:

```json
{ "hash": "d7761ad" }
```

- `files`: 1 to 200 different versions.
- `message`: up to 4096 bytes. Line feeds are the only control characters allowed.
- `operation`: 32 hexadecimal characters. Sending the same request again, as when the answer is lost, returns the commit already made instead of making another.

### `POST /api/commit/cancel`

Stops a commit if it has not been made, and says if it was.

```bash
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" "$GITAWAY/api/commit/cancel" \
  -d "{\"repo\":\"$ID\",\"operation\":\"$OPERATION\"}"
```

```json
{ "hash": "d7761ad" }
```

`hash` is `null` if the commit was not made. After that, the server refuses that operation until it is restarted.

### Codes of a refused commit

| `code` | Why |
| --- | --- |
| `content-changed` | A file or the branch changed since it was seen |
| `nothing-to-commit` | The files have no changes |
| `has-hooks` | The repo has hooks |
| `filtered-file` | A file uses a git filter |
| `signing-failed` | The commit could not be signed |
| `missing-identity` | Git has no name or email |
| `detached-head` | The repo is not on a branch |
| `in-progress` | A merge or a rebase, for example, is not over |
| `conflicts` | There are files with conflicts |
| `only-copy` | Git has the only copy of a file |
| `repo-busy` | Another git is using the repo |
| `too-many-files` | The status of the repo is too big to do it safely |
| `not-supported` | Something that only the PC can commit, as a submodule |
| `cancelled` | The commit was cancelled |
| `git-failed` | Git could not do it |

```json
{ "message": "The branch changed since you saw it. Check it again", "code": "content-changed" }
```

### `GET /api/history`

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/history?repo=$ID"
```

```json
{
  "commits": [
    { "hash": "d7761adf5f89910bbfd817d74da9e65f894c7862", "shortHash": "d7761ad", "date": "2026-12-27 18:07", "summary": "Fix the greeting", "author": "Ann Example" },
    { "hash": "4f94e782e93876c22ef135bdae094d7f0dcf6194", "shortHash": "4f94e78", "date": "2026-12-27 18:07", "summary": "Add a note", "author": "Ann Example" },
    { "hash": "38da6c348c4df4437da01b77957fa4ddb70949da", "shortHash": "38da6c3", "date": "2026-12-27 18:07", "summary": "Start the website", "author": "Ann Example" }
  ],
  "hasMore": false
}
```

The commits of the branch that is checked out, newest first, 50 at a time. For the next ones, send the `hash` of the first commit and how many to skip (up to 100000), so that new commits don't move the pages:

```bash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/history?repo=$ID&from=d7761adf5f89910bbfd817d74da9e65f894c7862&skip=50"
```

`date` is when the commit was written, in the time of the PC. `summary` and `author` are cut at 200 characters or less. Emails are never sent.

### `GET /api/history/commit`

```bash
COMMIT=4f94e782e93876c22ef135bdae094d7f0dcf6194  # a full hash
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/history/commit?repo=$ID&commit=$COMMIT"
```

```json
{
  "hash": "4f94e782e93876c22ef135bdae094d7f0dcf6194",
  "shortHash": "4f94e78",
  "date": "2026-12-27 18:07",
  "summary": "Add a note",
  "author": "Ann Example",
  "body": "With a second paragraph.",
  "messageTruncated": false,
  "files": [{ "path": "old.txt", "status": "added" }],
  "total": 1,
  "truncated": false
}
```

- `commit`: a full hash of the history of `HEAD`. Anything else is a 404.
- `summary` and `body`: up to 4000 characters together. `messageTruncated` says if there was more.
- `files`: compared with the first parent. The limit is 200 files or 64 KiB, and `total` counts all of them.

### `GET /api/history/diff`

```bash
COMMIT=d7761adf5f89910bbfd817d74da9e65f894c7862
curl -G -H "Authorization: Bearer $KEY" "$GITAWAY/api/history/diff" \
  --data-urlencode "repo=$ID" \
  --data-urlencode "commit=$COMMIT" \
  --data-urlencode "path=src/a file.ts"
```

```json
{ "path": "src/a file.ts", "status": "modified", "kind": "text", "patch": "@@ -1 +1 @@\n-one\n+two\n", "truncated": false }
```

As `/api/diff`, without `version`. `path` must be one of the files of that commit. In a partial clone, a file whose content is not on the PC is a 404, as nothing is downloaded.

### Good to know

- A device with `"write": true` can commit, so this is not a read-only server.
- Ignored files, such as a `.env` in `.gitignore`, are not listed among the changes. An untracked file that is not ignored is. A file that was committed once can be read in the history, even if it is ignored or deleted now.
- Git runs without external diffs, converters or filters. With Git LFS, some files may appear as modified when they are not.

## Similar projects

- [Pocket Diff](https://github.com/hideuch/pocket-diff): views the PC's git diffs in a phone browser over Tailscale. gitaway differs in that its client is a 3DS app, that it can commit, and in that, as a goal, it will also support editing files and more git operations.

## License

[MIT](LICENSE)
