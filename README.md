# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

You can view the changes and the history of the repos of your PC on the 3DS, at home or away from it, and commit from it. The connection is encrypted with [Tailscale](https://tailscale.com), or with TLS in [the local network](docs/connection.md#local-network). A device can only read until you [let it write](docs/server.md#letting-a-device-commit).

- **Server:** lists repos, changed files, diffs and past commits, and creates commits.
- **3DS client:** shows them, with colors for the added and removed lines and for the syntax of the code, and lets you choose what goes in a commit.

Editing files is not possible yet, and the only platform is the Nintendo 3DS ([roadmap](docs/roadmap.md)).

## Requirements

- **Server:** Node 24 or later, npm and git. Committing needs a git with `git hook list` (tested with 2.56.1): with an older one, the app says to update git.
- **Running it as a service:** also systemd for your user, as most desktop distributions have.
- **3DS client:** devkitPro with devkitARM, libctru, citro2d, citro3d and the 3DS tools, with the `DEVKITPRO` and `DEVKITARM` variables set. The first build also needs git, curl, CMake and Internet access, to download [its libraries](docs/development.md#libraries-of-the-3ds-client).
- **Connection:** a Tailscale account, with Tailscale running on the PC. To use it only at home, [the local network](docs/connection.md#local-network) is enough.
- **3DS:** one that can run homebrew.

## Getting started

1. **Install the server** on the PC, as a service that starts when you log in ([details](docs/server.md#run-it-as-a-service)):

   ```bash
   git clone https://github.com/KoyFC/gitaway.git
   cd gitaway/server
   npm ci
   npm run service:install
   ```

   Without systemd, run `npm run dev` instead, and open the page with `npm run page`.

2. **Open its page:** choose **gitaway** in the menu of applications, or run `gitaway` (`~/.local/bin/gitaway` if that folder is not in your `PATH`). See [the web page](docs/server.md#the-web-page).
3. **Add a folder** with your repos, under **Folders**.
4. **Turn on the [local network](docs/connection.md#local-network)** under **Local network**. Pairing needs it. If your PC has a firewall, run the commands that the page shows ([firewall](docs/connection.md#firewall)). It also listens on other private networks that the card joins: read [what others can see](docs/security.md#what-others-in-your-network-can-see-and-do).
5. **Build the 3DS app**, from `server/`:

   ```bash
   cd ../3ds
   make
   ```

   Copy `gitaway.3dsx` to `/3ds/gitaway.3dsx` on the SD card, and open gitaway from the Homebrew Launcher ([details](docs/3ds.md#build-and-install)).
6. **Pair the console** ([details](docs/connection.md#pairing-from-the-page)):
   - On the page, under **Devices**, give it a name, choose what it can do and press **Start pairing**. To let it commit, read [Letting a device commit](docs/server.md#letting-a-device-commit) first.
   - In **Computers** of the console, press Y, and type on the page the PIN that it shows.
   - When the page says that the PIN is right, press A on the console. **Only then.**
7. **To use it away from home**, set up [Tailscale](docs/connection.md#tailscale): its rules and a key, `tailscale serve` on the PC, and `tailscale_key` and `server` in `config.txt` on the SD card.

To do it from a terminal, use [`npm run pair`](docs/connection.md#pairing-from-a-terminal). To write `config.txt` without pairing, see [Tailscale without pairing](docs/connection.md#on-the-sd-card).

## Security

- Nothing is exposed to the Internet. Don't change that with `tailscale funnel`.
- **Never forward port 8423**, the one of the page, to another computer.
- A device can only read until you let it write. A read-only key still reads the changes of your repos and the history of the checked-out branches, with secrets that were deleted in a later commit. `"write": true` covers **every repo under your folders**, also the ones added later.
- Keep `~/.config/gitaway/config.json` private: in your local network, the hashes in it are enough to pass for your PC.
- `allow_http` is not encrypted.
- **If you lose the console**, revoke its key on each computer and then remove it from Tailscale: [follow these steps](docs/security.md#if-you-lose-the-console).

More in [Security](docs/security.md).

## Documentation

| File | What it answers |
| --- | --- |
| [docs/server.md](docs/server.md) | How do I run and set up the server, and what can each device do? |
| [docs/connection.md](docs/connection.md) | How do I pair the console and connect it, at home or away? |
| [docs/3ds.md](docs/3ds.md) | How do I use the app on the console, and what are its limits? |
| [docs/security.md](docs/security.md) | What is exposed, and what do I do if the console is lost? |
| [docs/api.md](docs/api.md) | What are the routes of the server? |
| [docs/development.md](docs/development.md) | How is the code laid out, and how does a commit work? |
| [docs/roadmap.md](docs/roadmap.md) | What is planned? |

## Similar projects

- [Pocket Diff](https://github.com/hideuch/pocket-diff): views the PC's git diffs in a phone browser over Tailscale. gitaway differs in that its client is a 3DS app, that it can commit, and in that, as a goal, it will also support editing files and more git operations.

## License

[MIT](LICENSE)
