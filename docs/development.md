# Development

How the code is laid out, its commands, how a commit is made and the libraries of the 3DS app.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Commands

[Requirements](../README.md#requirements) lists what each part needs.

### Server

From `server/`:

```bash
npm ci         # install dependencies
npm run dev    # run with auto-restart
npm test       # type-check and run the tests
npm run check  # type-check only
npm run pair   # add a console with the PIN that it shows
npm run page   # open the local page of the running server
npm run service:install    # install or update it as a service
npm run service:uninstall  # remove that service
npm run device:add -- <name>  # or create a key to copy by hand
npm run build  # compile to dist/
npm start      # run the compiled code
```

Without a config file the server starts with no folders and no devices: `npm run pair` writes it, or see [Configuration](server.md#configuration).

### 3DS client

From `3ds/`:

```bash
make        # build gitaway.3dsx
make test   # test on the PC the code that does not need a console (uses g++)
make clean  # remove build output
```

## How a commit works

- **What starts checked:** every file that can be committed. Your choice is kept, for each repo of each computer, while the app is open, and new files appear checked. There is one exception: after a list that was cut at 200 files, a file that was not in it appears unchecked if you had left any of that list unchecked, as it could have been hidden.
- **What goes in:** the last commit plus the checked files, each one as it is on the disk. Git still converts line endings as your settings say.
- **Unchecked files** are left as they are, also what git already had added for them. It does not go in the commit.
- **A file that was already staged** (with `git add`) goes in as it is on the disk. If the staged version was different, git's staging area is updated to match the commit, and the server prints the id of the replaced version:

  ```text
  Replacing the staged version of "src/a file.ts" in website: 19d9cc8584ac2c7dcf57d2680375e80f099dc481
  ```

  **To recover it:** in that repo, `git cat-file -p <id>` shows it, so `git cat-file -p <id> > recovered.txt` saves it.

  Git removes unused content after a while, usually two weeks or more, so don't wait.
- **If something changed** since you saw it (a checked file, or the branch), the commit is not made. Check again.
- **The message** is kept as you write it, except for spaces and empty lines that git removes. Lines that start with `#` are kept.
- **Author and signature** come from your git settings. With `commit.gpgSign`, the commit is signed on the PC.
- The server never pushes. It prints each commit with the device that made it, and the reflog of the branch has a `commit (gitaway ...)` entry.
- **If the server is stopped** while it commits, a commit that has not changed the repo yet is given up and the app says that it was not made. One that is already changing it ends first. Ctrl+C a second time, or a second `SIGTERM`, ends the server at once.

## Libraries of the 3DS client

`make` downloads fixed versions of them, checks their content and builds them in `3ds/deps/`. If you share `gitaway.3dsx`, include their licenses.

| Library | Use | License |
| --- | --- | --- |
| [libts3ds](https://github.com/cadl/libts3ds), with the changes in `3ds/libts3ds/gitaway.patch` | Tailscale | MIT |
| [WireGuard for lwIP](https://github.com/smartalock/wireguard-lwip) and [lwIP](https://github.com/lwip-tcpip/lwip), in libts3ds | Encrypted tunnel | BSD-3-Clause |
| [cJSON](https://github.com/DaveGamble/cJSON), in libts3ds | Messages of Tailscale | MIT |
| [Mbed TLS](https://github.com/Mbed-TLS/mbedtls) 4.1 LTS | Connection to the relays and in the local network | Apache-2.0 |

The changes to libts3ds let every wait be cancelled, verify the relays with the current Mbed TLS, take the time from Tailscale and use the relay of the PC.
