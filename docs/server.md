# The server

How to run the server on the PC, set it up, and decide what each device can do.

- [Run it as a service](#run-it-as-a-service)
- [The web page](#the-web-page)
- [Configuration](#configuration)
- [Letting a device commit](#letting-a-device-commit)
- [History of commits](#history-of-commits)

## Run it as a service

Install the server once, and it starts by itself. It is a systemd service of your user, not of root, so it uses your git settings and your keys. From `server/`:

```bash
npm ci
npm run service:install
```

It copies what it needs to `~/.local/share/gitaway/app`, so the repo is not used after that, and writes these files:

| File | What it is |
| --- | --- |
| `~/.config/systemd/user/gitaway.service` | The service |
| `~/.local/bin/gitaway` | The command |
| `~/.local/share/applications/gitaway.desktop` | The entry of the menu of applications |

If you set them, `XDG_CONFIG_HOME` moves the service file, and `XDG_DATA_HOME` the copy of the program and the menu entry. The config and the history are [where they are without the service](#configuration).

It runs nothing as root, and refuses to replace a file or a folder that it did not create. If `npm run dev` or `npm start` is running, stop it first.

### Using it

- **Open it:** choose **gitaway** in the menu of applications, or run `gitaway`, which opens [the page](#the-web-page).
  - If `~/.local/bin` is not in your `PATH`, the installer says so: add it, or run `~/.local/bin/gitaway`.
  - If the service is stopped, the command starts it.
  - From the menu there is no terminal, so what fails is said in a notification, if `notify-send` is there.
- **Update it:** run `npm ci` and `npm run service:install` again, with the new code. The old server runs until the new one is ready. If the new one does not stay running, the previous one is put back.
- **Logs:** what the server prints, which these docs mention in other places, is in `journalctl --user -u gitaway` (`-f` follows it). `systemctl --user status gitaway` says if it is running.
- **Stop it:** `systemctl --user stop gitaway`, until the next time you log in or run `gitaway`. Do it before `npm run dev`, as both use port 8420. A commit that is being made [ends first](development.md#how-a-commit-works); systemd waits up to a minute.

### Uninstall it

`gitaway uninstall`, or `npm run service:uninstall` from `server/`. It removes the service and the program, and then asks if it must delete `config.json` and the history of commits too.

- The default is no, and without a terminal they are kept: a new install uses them again.
- If you delete them, your devices have to be [paired](connection.md#pairing-at-home) again.
- If `config.json` is a link, only the link is deleted.

### When it runs

It starts when you log in, and stops when you log out. To have it running from the start of the PC, also with no session open:

```bash
loginctl enable-linger "$USER"    # undo it with: loginctl disable-linger "$USER"
```

This applies to all the services of your user, not only to gitaway, and it has limits:

- Without a desktop session there is no page to open on the PC, and no window to choose a folder.
- An agent that starts or is unlocked when you log in, as for signing, is not there until you do.
- A home that is only decrypted when you log in can't be read before that.
- The PC still has to be on and not sleeping.

### Differences from running it in a terminal

The service does not have the environment of your terminal:

- **`GITAWAY_` variables** are not used: it reads `~/.config/gitaway/config.json` and listens on the usual ports. The installer warns if one is set.
- **`XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `GNUPGHOME`** are copied as they are when you install it. Install it again if you change them.
- **`PATH`** only has the folders of `node` and `git` and the usual ones of the system.
- **Node** is the one that installed it. With nvm or fnm, removing that version stops the service from starting: run `npm run service:install` again with the new one.

### Signing commits

If git signs your commits, the service needs an agent that it can reach, and that does not have to ask in a terminal:

- **GPG:** `gpg-agent` is found on its own. A key with a password needs a graphical `pinentry`, or to be already unlocked.
- **SSH** (`gpg.format=ssh`): the service needs `SSH_AUTH_SOCK`. Check it with `systemctl --user show-environment`. If it is not there, `systemctl --user edit gitaway` and add the socket of your agent, which `echo "$SSH_AUTH_SOCK"` shows in a terminal:

  ```ini
  [Service]
  Environment=SSH_AUTH_SOCK=%t/ssh-agent.socket
  ```

  `%t` is `/run/user/<your id>`. Then `systemctl --user restart gitaway`.

  The key has to be added to the agent (`ssh-add`), as the server never asks for its password. Uninstalling does not remove what you added with `edit`.

If it can't sign, the console says that the commit could not be signed.

## The web page

A running server has a page that only this PC can open. With [the service](#run-it-as-a-service) installed, choose **gitaway** in the menu of applications or run `gitaway`. Without it, from `server/`:

```bash
npm run page
```

It opens your browser with a link that works once and for a minute. In a terminal it prints the link too, for a browser that can't read the file that opens it, as some sandboxed ones. The page shows the server and changes its [config](#configuration):

| Part | What you see | What you can change |
| --- | --- | --- |
| Devices | In which repos each one can commit | **Change permission:** read only, every repo (it asks first) or only some. **Revoke:** its key stops working (it asks first). [Pair a device](connection.md#pairing-from-the-page) |
| Folders | The repos found in each one. They are searched when the page opens, when the folders change and when you come back to its tab | Add a folder, with **Check** to see how many repos it has before, or remove one. No file of it is deleted |
| Local network | Its address, what can't be opened and the [firewall](connection.md#firewall) commands | Turn it on in one of the network cards of this PC, or off |
| Last commits | The last 50 [commits of your devices](#history-of-commits) | Nothing |

**Browse...** opens the window of your desktop to choose a folder. It needs zenity or kdialog: without them, or without a desktop, type the path, from `/` or `~`.

A change is saved in `config.json` and applied at once, keeping what the page does not know. If the file changed since the page read it, nothing is saved: check it and try again. If the file is not valid, the page says so, shows what the server is still using and does not write over it.

The page is on `127.0.0.1:8423`, whatever `GITAWAY_HOST` says. `GITAWAY_PAGE_PORT` changes the port, for the server and for `npm run page`, but not for the service or `gitaway`, which always use 8423.

It needs `XDG_RUNTIME_DIR`, which a normal session has. Without it, or with the port in use, the server says so and runs without the page.

**Never forward port 8423** to another computer, with `tailscale serve`, SSH or anything else. A session lasts 12 hours, or until you close the tab or the server restarts.

See [what the page protects, and what it does not](security.md#what-the-page-protects).

## Configuration

The config is in `~/.config/gitaway/config.json`, outside the repo so that it cannot be committed. Set `GITAWAY_CONFIG` to use another path. [Pairing](connection.md#pairing-at-home) and [the page](#the-web-page) write it.

### By hand

You can also do it by hand, and copy the key to the console yourself, as [Tailscale without pairing](connection.md#on-the-sd-card) needs:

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

3. Start the server with `npm run dev`, or with `npm run build` and `npm start`, or [install it as a service](#run-it-as-a-service).

The server also starts without that file, with no folders and no devices, and reads it when it appears. To add a console, [pair it](connection.md#pairing-at-home). To do it without pairing, create the file by hand with a folder in `roots`:

```bash
mkdir -p ~/.config/gitaway
echo '{ "roots": ["/home/you/projects"], "devices": [] }' > ~/.config/gitaway/config.json
chmod 600 ~/.config/gitaway/config.json
```

### Changes to the file

A running server applies a change to `roots`, `devices` or `lan` on its own, within about a second. To revoke a key, use **Revoke** in [the page](#the-web-page), or delete its device from `devices`: its next request is refused.

If the file is not valid, or it is deleted, the server says so and keeps the previous one. **Deleting the file revokes nothing.**

### Which repos are found

Repos are searched up to 4 levels below each root, including the ones inside other repos. Symbolic links and `node_modules` are skipped. A root that does not exist or is not a folder is skipped with a warning, and searched again once it is there.

### Addresses and ports

The server listens on `127.0.0.1:8420`, so only the PC itself can reach it, unless you turn on [the local network](connection.md#local-network), which opens another port. Tailscale brings the connections of the 3DS to `127.0.0.1:8420`.

**Leave it like that:** with `GITAWAY_HOST` on any other address, the key and your code travel unencrypted.

`GITAWAY_PORT` changes the port. [The local page](#the-web-page) has another one, 8423, also only for this PC.

## Letting a device commit

A new device can only read. To let it commit, say yes when `npm run pair` asks or choose it when pairing from the page, use **Change permission** in [the page](#the-web-page), or add `"write": true` to it:

```json
{ "name": "3ds", "keyHash": "...", "write": true }
```

With `true` it applies to **every repo under `roots`**, also to the ones that are added later. To let it commit only in some repos, give their folders instead:

```json
{ "name": "3ds", "keyHash": "...", "write": ["/home/you/projects/website", "/home/you/projects/app"] }
```

- Each entry is the folder of a repo, not one above it: `/home/you/projects` does not cover the repos inside it.
- The path is absolute and real, without symbolic links, as `pwd -P` prints it in the repo.
- A repo that is not in the list, such as a new one, is read only.
- Moving or renaming a repo takes its permission away.

An empty list is the same as no `write`.

To take the permission back, choose **Read only** or uncheck the repo in the page, or edit the file: remove the repo from the list, or delete `write` (or set it to `false`). None of this needs a restart.

Read [If you lose the console](security.md#if-you-lose-the-console) before turning it on.

## History of commits

The server keeps the last 500 commits or so that your devices made: date, device, name of the repo, branch, full hash and title, the first line of the message up to 200 characters. It never has keys or their hashes.

It is in `~/.local/state/gitaway/commits.jsonl` (under `XDG_STATE_HOME`, if you set it), one commit per line, and only you can read it. With `GITAWAY_CONFIG`, it is `commits.jsonl` beside that config. `GITAWAY_STATE` sets another path for the file. You can delete it at any time. A commit is made even if it can't be written there, and the server says why.
