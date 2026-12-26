# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

Initial skeleton. The client and the server do not talk to each other yet.

- **Server:** only responds to `GET /api/health`.
- **3DS client:** shows a line of text on each screen and exits with START.

First goal: view a real diff from the PC on the 3DS over local Wi-Fi.

## Platforms

- **Current:** Nintendo 3DS.
- **Planned:** Switch, phone, tablet and PC.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Requirements

- **Server:** Node 24 or later and npm.
- **3DS client:** devkitPro with devkitARM, libctru, citro2d, citro3d and the 3DS tools, with the `DEVKITPRO` and `DEVKITARM` variables set.

## Commands

Server, from `server/`:

```bash
npm ci         # install dependencies
npm run dev    # run with auto-restart
npm test       # type-check and run the tests
npm run check  # type-check only
npm run build  # compile to dist/
npm start      # run the compiled code
```

It listens on `127.0.0.1:8420`. To check it:

```bash
curl http://127.0.0.1:8420/api/health
```

Use the `GITAWAY_HOST` and `GITAWAY_PORT` variables to change the address. There is no authentication yet, so do not expose it outside the PC.

3DS client, from `3ds/`:

```bash
make        # build gitaway.3dsx
make clean  # remove build output
```

## Similar projects

- [Pocket Diff](https://github.com/hideuch/pocket-diff): views the PC's git diffs in a phone browser over Tailscale. gitaway differs in that its client is a 3DS app and in that, as a goal, it will also support editing files and running git operations.

## License

[MIT](LICENSE)
