# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

The server can already show the changes in your repos, but the client does not talk to it yet.

- **Server:** lists repos, changed files and diffs. It is read-only.
- **3DS client:** shows a line of text on each screen and exits with START.

First goal: view a real diff from the PC on the 3DS over local Wi-Fi.

## Platforms

- **Current:** Nintendo 3DS.
- **Planned:** Switch, phone, tablet and PC.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Requirements

- **Server:** Node 24 or later, npm and git.
- **3DS client:** devkitPro with devkitARM, libctru, citro2d, citro3d and the 3DS tools, with the `DEVKITPRO` and `DEVKITARM` variables set.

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

Restart the server after any change to the file. To revoke a key, delete its device from `devices`.

Repos are searched up to 4 levels below each root, including the ones inside other repos. Symbolic links and `node_modules` are skipped.

The server listens on `127.0.0.1:8420`, so only the PC itself can reach it. The `GITAWAY_HOST` and `GITAWAY_PORT` variables change the address. There is no HTTPS yet: on any other address, the key and your code travel unencrypted.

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
