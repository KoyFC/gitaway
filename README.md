# gitaway

A Nintendo 3DS homebrew app for checking and tweaking the code on your PC while you are away from home. It will be a text viewer/editor and a git diff viewer: only text and data travel over the network, with no video streaming or remote desktop.

## Current status

You can view the changes and the history of the repos of your PC on the 3DS, at home or away from it, and commit from it. The connection is encrypted with [Tailscale](https://tailscale.com), or with TLS in [the local network](#local-network). A device can only read until you [let it write](#letting-a-device-commit).

- **Server:** lists repos, changed files, diffs and past commits, and creates commits. It can [run as a service](#run-it-as-a-service) that starts when you log in, and it is set up from [a local page](#the-web-page).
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

## Planned: more for the service

[Running it as a service](#run-it-as-a-service) and [its page](#the-web-page) work on Linux. Not built yet:

- **A computer without a screen:** the page can give write permission, so only the PC itself can open it. Such a computer needs another safe way in, still to be decided.
- **A tray icon** to see if it is running and to open the page.
- **A package that does not need Node** installed.

A full native interface is not planned, as it would repeat the web page.

## Structure

- `server/`: TypeScript and Express service on Node that runs on the PC (Linux).
- `3ds/`: C++ client using libctru and citro2d.

## Requirements

- **Server:** Node 24 or later, npm and git. Committing needs a git with `git hook list` (tested with 2.56.1): with an older one, the app says to update git.
- **Running it as a service:** also systemd for your user, as most desktop distributions have. zenity or kdialog are only needed to choose a folder with a window.
- **3DS client:** devkitPro with devkitARM, libctru, citro2d, citro3d and the 3DS tools, with the `DEVKITPRO` and `DEVKITARM` variables set. The first build also needs git, curl, CMake and Internet access, to download [its libraries](#libraries-of-the-3ds-client).
- **Connection:** a Tailscale account, with Tailscale running on the PC. To use it only at home, [the local network](#local-network) is enough.

## Commands

Server, from `server/`:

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

Without a config file the server starts with no folders and no devices: `npm run pair` writes it, or see [Configuration](#configuration).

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

- **Open it:** choose **gitaway** in the menu of applications, or run `gitaway`, which opens [the page](#the-web-page). If `~/.local/bin` is not in your `PATH`, the installer says so: add it, or run `~/.local/bin/gitaway`. If the service is stopped, the command starts it. From the menu there is no terminal, so what fails is said in a notification, if `notify-send` is there.
- **Update it:** run the same two commands with the new code. The old server runs until the new one is ready. If the new one does not stay running, the previous one is put back.
- **Logs:** what the server prints, which this README mentions in other parts, is in `journalctl --user -u gitaway` (`-f` follows it). `systemctl --user status gitaway` says if it is running.
- **Stop it:** `systemctl --user stop gitaway`, until the next time you log in or run `gitaway`. Do it before `npm run dev`, as both use port 8420. A commit that is being made [ends first](#how-a-commit-works); systemd waits up to a minute.
- **Uninstall it:** `gitaway uninstall`, or `npm run service:uninstall` from `server/`. It removes the service and the program, and then asks if it must delete `config.json` and the history of commits too. The default is no, and without a terminal they are kept: a new install uses them again. If you delete them, your devices have to be [paired](#pairing-at-home) again. If `config.json` is a link, only the link is deleted.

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

  `%t` is `/run/user/<your id>`. Then `systemctl --user restart gitaway`. The key has to be added to the agent (`ssh-add`), as the server never asks for its password. Uninstalling does not remove what you added with `edit`.

If it can't sign, the console says that the commit could not be signed.

3DS client, from `3ds/`:

```bash
make        # build gitaway.3dsx
make test   # test on the PC the code that does not need a console (uses g++)
make clean  # remove build output
```

## Pairing at home

The console and the PC agree on a key with a 6-digit PIN. No file has to be made or edited by hand, on the SD card or on the PC. Both have to be in the same network. It is done from [the page](#pairing-from-the-page) of a running server, or from a terminal as here.

1. Build the app with `make` in `3ds/`, copy `3ds/gitaway.3dsx` to `/3ds/gitaway.3dsx` on the SD card, and open gitaway from the Homebrew Launcher.
2. On the PC, from `server/`:

   ```bash
   npm ci
   npm run pair
   ```

3. Answer what it asks. Some questions only appear when they are needed:
   - **Folder with your repos:** if the config has none.
   - **Which network card:** the one in the network of the console. It is asked if there are several, and then you confirm it. This turns [the local network](#local-network) on, and it is not asked again.
   - **Name of the console:** `3ds` by default.
   - **Let it commit in every repo?** Read [Letting a device commit](#letting-a-device-commit) before saying yes.
4. It prints the commands that open [the firewall](#firewall). Run them in another terminal if it blocks the console, and leave `npm run pair` waiting. **From here there are 3 minutes** to type the right PIN.
5. In **Computers**, press Y. The console finds the PC and shows a PIN.
6. Type the PIN on the PC. 3 wrong ones end it.
7. When the PC says that the PIN is right, press A on the console, within 2 minutes. **Only then.** The console saves the key in `/3ds/gitaway/config.txt`, and the PC in `config.json`.
8. Pairing does not start the server. If it [runs as a service](#run-it-as-a-service), it is already running. Otherwise start it from `server/`:

   ```bash
   npm run dev
   ```

   Then, on the console, leave the pairing screen and press X if the PC does not show.

If `npm run pair` ends before that, nothing was saved on the PC: run it again.

`npm run pair` and the server can run at the same time. A running server applies the new console and the folders on its own.

Pairing again replaces the key when both sides agree: give the console the same name on the PC and answer yes to replacing it, and press A to replace it on the console. The console replaces the computer that has the name of the PC, the one that its pairing screens show. If it has that PC under another name, pairing adds a second one: move its `server` line, if any, to the new one, and delete the old one.

### Pairing from the page

With the server running, [open the page](#the-web-page), which does the same as `npm run pair`:

1. If [the local network](#local-network) is off, turn it on under **Local network**.
2. Under **Devices**, give the console a name, choose what it can do ([Letting a device commit](#letting-a-device-commit)) and press **Start pairing**. If there is already a device with that name, it starts with its permission, and you have to check **Replace its key**.
3. In **Computers** of the console, press Y. Type on the page the PIN that it shows, within 3 minutes. 3 wrong ones end it. If the console does not find the PC, run in a terminal the [firewall](#firewall) commands that the page shows.
4. When the page says that the PIN is right, press A on the console, within 2 minutes. **Only then.**

Only one console is paired at a time. Closing the tab does not stop it: it ends on its own, or with **Cancel pairing**. It can't run at the same time as `npm run pair`.

## Configuration

The config is in `~/.config/gitaway/config.json`, outside the repo so that it cannot be committed. Set `GITAWAY_CONFIG` to use another path. [Pairing](#pairing-at-home) and [the page](#the-web-page) write it. You can also do it by hand, and copy the key to the console yourself, as [Tailscale without pairing](#on-the-sd-card) needs:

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

The server also starts without that file, with no folders and no devices, and reads it when it appears. To add a console, [pair it](#pairing-at-home). To do it without pairing, create the file by hand with a folder in `roots`:

```bash
mkdir -p ~/.config/gitaway
echo '{ "roots": ["/home/you/projects"], "devices": [] }' > ~/.config/gitaway/config.json
chmod 600 ~/.config/gitaway/config.json
```

A running server applies a change to `roots`, `devices` or `lan` on its own, within about a second. To revoke a key, use **Revoke** in [the page](#the-web-page), or delete its device from `devices`: its next request is refused.

If the file is not valid, or it is deleted, the server says so and keeps the previous one. **Deleting the file revokes nothing.**

Repos are searched up to 4 levels below each root, including the ones inside other repos. Symbolic links and `node_modules` are skipped. A root that does not exist or is not a folder is skipped with a warning, and searched again once it is there.

The server listens on `127.0.0.1:8420`, so only the PC itself can reach it, unless you turn on [the local network](#local-network), which opens another port. Tailscale brings the connections of the 3DS to `127.0.0.1:8420`. Leave it like that: with `GITAWAY_HOST` on any other address, the key and your code travel unencrypted. `GITAWAY_PORT` changes the port. [The local page](#the-web-page) has another one, 8423, also only for this PC.

### Letting a device commit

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

An empty list is the same as no `write`. To take the permission back, choose **Read only** or uncheck the repo in the page, or edit the file: remove the repo from the list, or delete `write` (or set it to `false`). None of this needs a restart. Read [If you lose the console](#if-you-lose-the-console) before turning it on.

### History of commits

The server keeps the last 500 commits or so that your devices made: date, device, name of the repo, branch, full hash and title, the first line of the message up to 200 characters. It never has keys or their hashes.

It is in `~/.local/state/gitaway/commits.jsonl` (under `XDG_STATE_HOME`, if you set it), one commit per line, and only you can read it. With `GITAWAY_CONFIG`, it is `commits.jsonl` beside that config. `GITAWAY_STATE` sets another path for the file. You can delete it at any time. A commit is made even if it can't be written there, and the server says why.

## The web page

A running server has a page that only this PC can open. With [the service](#run-it-as-a-service) installed, choose **gitaway** in the menu of applications or run `gitaway`. Without it, from `server/`:

```bash
npm run page
```

It opens your browser with a link that works once and for a minute. In a terminal it prints the link too, for a browser that can't read the file that opens it, as some sandboxed ones. The page shows the server and changes its [config](#configuration):

| Part | What you see | What you can change |
| --- | --- | --- |
| Devices | In which repos each one can commit | **Change permission:** read only, every repo (it asks first) or only some. **Revoke:** its key stops working (it asks first). [Pair a device](#pairing-from-the-page) |
| Folders | The repos found in each one. They are searched when the page opens, when the folders change and when you come back to its tab | Add a folder, with **Check** to see how many repos it has before, or remove one. No file of it is deleted |
| Local network | Its address, what can't be opened and the [firewall](#firewall) commands | Turn it on in one of the network cards of this PC, or off |
| Last commits | The last 50 [commits of your devices](#history-of-commits) | Nothing |

**Browse...** opens the window of your desktop to choose a folder. It needs zenity or kdialog: without them, or without a desktop, type the path, from `/` or `~`.

A change is saved in `config.json` and applied at once, keeping what the page does not know. If the file changed since the page read it, nothing is saved: check it and try again. If the file is not valid, the page says so, shows what the server is still using and does not write over it.

The page is on `127.0.0.1:8423`, whatever `GITAWAY_HOST` says. `GITAWAY_PAGE_PORT` changes the port, for the server and for `npm run page`, but not for the service or `gitaway`, which always use 8423. It needs `XDG_RUNTIME_DIR`, which a normal session has. Without it, or with the port in use, the server says so and runs without the page.

| It protects from | How |
| --- | --- |
| Other websites that you visit | The page only answers to its own address, and refuses requests that come from another site |
| Other users of this PC | The link is only given through a folder that only you can open, and nothing else is answered without a session |
| A forwarded port | Nothing but the files of the page, without any data, is answered without a session |

It does **not** protect from programs that run as your user, or from root: they can ask for a link, and they can already edit `config.json`.

**Never forward port 8423** to another computer, with `tailscale serve`, SSH or anything else. A session lasts 12 hours, or until you close the tab or the server restarts.

## Using the 3DS client

You need a 3DS that can run homebrew. The console joins your Tailscale network as one more device, so it works at home and on any other Wi-Fi without changing anything. No port is opened in the router. At home, it can also connect to the PC through [the local network](#local-network), with or without Tailscale.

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

1. [Pair the console](#pairing-at-home), or follow [Configuration](#configuration) to create a key for it and choose your folders.
2. [Install it as a service](#run-it-as-a-service), or start the server from `server/` with `npm run dev` or `npm start`.
3. Let Tailscale pass its connections to the server. This is kept after restarting the PC:

   ```bash
   sudo tailscale serve --bg --tcp=8420 tcp://localhost:8420
   ```

   To undo it: `sudo tailscale serve --tcp=8420 off`.

The PC has to be on and not sleeping. Don't use `tailscale funnel`, which would open the server to the whole Internet.

### On the SD card

1. Copy `3ds/gitaway.3dsx` to `/3ds/gitaway.3dsx`.
2. Pairing does not set up Tailscale. After [pairing](#pairing-at-home), open `/3ds/gitaway/config.txt`, add `tailscale_key` at the top, and `server`, with the Tailscale address of the PC, to the block of that PC:

   ```ini
   tailscale_key=<auth key>
   computer=Desktop
   key=<device key, already there>
   # The port is optional: 8420 by default
   server=100.64.0.1:8420
   ```

   To do it without pairing, create the folder `/3ds/gitaway/` and in it that file, with the key that `device:add` shows.

   `server` must be an IPv4 address, not a name. The app never shows the address or the keys on screen.
3. Open gitaway from the Homebrew Launcher, and press A on your PC under **Tailscale** in the list of computers. When it shows your repos, delete the `tailscale_key` line: the console already has its own identity, in `tailscale.state`.

### Several computers

The app can keep up to 8, and you choose one when you open it. [Pair](#pairing-at-home) with each one. Each gets its own block in `config.txt`, which starts with `computer=` and the name to show:

```ini
tailscale_key=<auth key>

computer=Desktop
key=<device key of Desktop>
server=100.64.0.1:8420

computer=Laptop
key=<device key of Laptop>
server=100.64.0.2:8420
```

- A name has up to 32 characters, and two computers can't share a name or a key. If two PCs have the same name, change the one of the first block before pairing the second, or its key is replaced.
- In a block, `server` is optional. A computer without it is only reached in [the local network](#local-network).
- With blocks, every `server`, `key` and `allow_http` line goes below a `computer` line. A file without them is one computer, named "PC".
- Each computer needs its own [server](#configuration), its own key (pair with it, or run `device:add` on it) and, over Tailscale, its own `tailscale serve`. Add its address to the grant of the console too: `"dst": ["100.64.0.1", "100.64.0.2"]`.
- The key of a computer is only sent to that one. Choosing another one with Tailscale joins the network again, which takes a few seconds.

### Local network

At home, the console can find your PC and connect to it directly. The connection is encrypted with TLS, with a secret made from the key of the device. There is nothing new to type on the console. It is off until you turn it on in each PC, which [`npm run pair`](#pairing-at-home) does after asking.

#### Turn it on

`npm run pair` does the first two steps, and so does **Turn on** in [the page](#the-web-page). To do them by hand:

1. Find the name of the network card of the PC, Wi-Fi or cable. It is the one with the address of your home network, such as `wlp3s0` with `192.168.1.20`:

   ```bash
   ip -4 -br addr
   ```

2. Add `lan` to `config.json`, with that name. Don't name the card of a VPN or of containers.

   ```json
   {
     "roots": ["/home/you/projects"],
     "devices": [{ "name": "3ds", "keyHash": "..." }],
     "lan": { "interface": "wlp3s0" }
   }
   ```

   The server follows the card, not your home network: on a café, work or hotel Wi-Fi that gives the card a private address, it listens there too. On a PC that travels, [turn it off](#turn-it-off) if you don't want that.
3. A running server applies it on its own. It keeps listening on `127.0.0.1` for Tailscale, and it also prints:

   ```text
   Answering on the local network (wlp3s0, TCP port 8421)
   Devices can find this server on the local network (UDP port 8421)
   ```

4. Check [the firewall](#firewall).

`"port"` in `lan` changes the TCP port: then open that one for TCP. The search always uses UDP 8421.

#### Firewall

| Port | Use | When |
| --- | --- | --- |
| UDP 8421 | The search | While the server runs with `lan` |
| TCP 8421 (or your `port`) | The connection | While the server runs with `lan` |
| UDP and TCP 8422 | Pairing | Only while pairing, with `npm run pair` or from the page |

`npm run pair` prints the commands for ufw or firewalld, the one that is running, with the network of your card, and the page shows them while the local network is on. The server never changes the firewall. With `192.168.1.0/24` and ufw:

```bash
sudo ufw allow from 192.168.1.0/24 to any port 8421:8422 proto tcp
sudo ufw allow from 192.168.1.0/24 to any port 8421:8422 proto udp
```

With firewalld, the `FedoraWorkstation` zone already lets these ports in. In another zone:

```bash
firewall-cmd --get-active-zones   # shows the zone of the card
sudo firewall-cmd --permanent --zone=<zone> --add-port=8421-8422/tcp --add-port=8421-8422/udp
sudo firewall-cmd --reload
```

With another firewall, allow those ports. Installing the service changes nothing in the firewall either.

Port 8422 can stay open, as nothing listens there when no device is being paired. To close it, delete the rules that include it (`delete` before `allow` in ufw; `--remove-port` instead of `--add-port` in firewalld, and then `--reload`) and add them again for 8421 only. With your own `port`, 8422 may have a rule of its own, which is the only one to delete.

The server only listens while the card has a private address (`10.x.x.x`, `172.16.x.x` to `172.31.x.x` or `192.168.x.x`), and only answers the devices of that network. Until then, it prints this, and it checks again every few seconds:

```text
Local network: waiting for wlp3s0 to have a private IPv4 address
```

If another program has the port, it prints `Local network: can't listen on TCP port 8421 (EADDRINUSE). Trying again`, or the same with `UDP`.

#### On the SD card

A `config.txt` that works with Tailscale needs no change: the computer also shows under **Local network** when it answers. A computer that you only use at home needs a `computer` line and its key, and no `server`, which is what pairing writes:

```ini
computer=Desktop
key=<device key of Desktop>
```

The app looks for your computers when it opens, and when you press X. A guest Wi-Fi, a router that keeps its devices apart (client isolation) or a VPN on the PC can stop it. Tailscale still works then.

#### What others in your network can see and do

This applies to whatever network the PC or the console joins, not only to yours at home. The console asks on any Wi-Fi it is on.

- **The search:** the console sends a question to the whole network. It shows that something is looking for gitaway, and for how many computers. It has no keys or names, and it is different every time.
- **The answer:** the PC only answers a question made with the key of one of its devices. Others get nothing from UDP 8421.
- **A repeated question:** the server ignores one that it has already answered. It only remembers the last 4096, until it restarts or `lan` changes. A question recorded where this PC did not see it, or that it has forgotten, can get an answer. That tells that this PC knows that device, and nothing else.
- **The open port:** anyone can see that TCP 8421 speaks TLS. Without a key, the handshake fails, and nothing of the API answers.
- **A false PC:** someone can copy the answer of your PC from another address. The console starts a handshake with it, which it can't complete, so it never gets the key or a request. But enough copies can keep the console from reaching your PC.
- **Someone in the middle** can stop or delay the connection, but not read it or change it.
- **Taking up the server:** it has limits of connections and of questions a second, and a few machines can use them all up, so your console can't get in. A flood can also keep one CPU core busy. In tests on the PC itself, the server kept answering on `127.0.0.1`, which Tailscale uses.

While pairing, so only while `npm run pair` or a pairing from the page runs:

- **What is visible:** anyone in the network can see the name of the PC, the port, and that it is pairing.
- **Getting in the way:** others can make the pairing fail. They can't get the key, which never travels.
- **Someone in the middle** makes the console show a different PIN from the one that the PC can accept. The chance of guessing is at most about 20 in a million for each run.
- **Press A only if the PC says that the PIN is right.** A false PC can show the next screen on the console without it. Pressing A there saves a key shared with a stranger, over the one of the computer with that name, if there is one.

#### Keep `config.json` private

`config.json` only has the hash of each key, and the API does not accept it. **But in the local network, the hash is enough to pass for your PC.** Whoever can read that file and is in a network with your console can make the console send them the key, and then use it. Don't put the file in shared dotfiles or in backups that others can read.

If it may have leaked, change the key, by [pairing again](#pairing-at-home):

1. Run `npm run pair` on that PC, or pair from its page. Give the console the **same name** as before, such as `3ds`, and answer yes to replacing its key. With another name, the old key would keep working. It asks again if the console can commit.
2. On the console, press Y, type the PIN on the PC, and press A. It then asks to replace the computer with the name of the PC: press A again. If it does not ask, it has added a second one: see [pairing again](#pairing-at-home).

When the PC says `Paired`, the old key stops working, with no restart. By hand, delete the device from `devices`, run `npm run device:add -- 3ds`, give it the same `write` as before, if it had one, and put the new key in `config.txt`.

#### Turn it off

Use **Turn off** in [the page](#the-web-page), or delete `lan` from `config.json`. A running server stops listening there on its own.

### Unencrypted connection (`allow_http`)

The console can also connect to the local address of the PC with no encryption at all: **anyone in the same network could read the key and your code, and use the key, to commit too if it can write.** It is only kept for older setups. Use the encrypted connection above.

It needs the server started with `GITAWAY_HOST=<address of the PC>`, and a `server` with that private address and `allow_http=yes` in `config.txt`. In the list it shows as **Not encrypted**, and the app never selects it by itself.

To move from it to the encrypted connection:

1. [Turn the local network on](#turn-it-on), and start the server without `GITAWAY_HOST`.
2. In `config.txt`, delete `server` and `allow_http`, and put a `computer` line above the key if there is none.
3. [Change the key](#keep-configjson-private), as it has travelled unencrypted.

### If you lose the console

The SD card has the keys of the device and the identity of the console, all unencrypted. Revoke them:

1. First the keys: on **each computer** of `config.txt`, one by one, press **Revoke** in [the page](#the-web-page), or delete the device from `~/.config/gitaway/config.json`. A running server refuses its next request, with no restart. Delete only the device, not the file: without it, or with a mistake in it, the server keeps the previous one, and says `Keeping the previous config`. In your local network, this is the only step that stops the console.
2. Then, if it used Tailscale: in [Machines](https://console.tailscale.com/admin/machines), remove `gitaway-3ds`. It can't reach your computers through Tailscale any more.

To use it again, or another console, delete `/3ds/gitaway/tailscale.state`, and [pair](#pairing-at-home) or repeat the steps with new keys.

Until you revoke them, whoever has the SD card can, while the PC is on and they can reach it:

- **With any key, also a read-only one:** read the changes of your repos and the whole history of the branch that is checked out in each one, including what was merged into it. That includes passwords or keys that were committed once and deleted in a later commit.
- **With a key that can write:** in the repos where it can, also create commits with your name, from the changes that are already in your repos. They are signed if git signs your commits and the signing key is unlocked.

A key that can write can't edit files, push, discard your changes on the disk or run your git hooks. It can replace [a version that you had added with git](#how-a-commit-works).

### What is exposed

- **To the Internet:** nothing.
- **When:** while the server runs. [As a service](#run-it-as-a-service), that is all the time that you are logged in, also the local network if it is on; with linger, all the time that the PC is on.
- **To other users and programs of this PC:** the API, which needs a key, and [the local page](#the-web-page), which needs a session.
- **To your local network:** nothing, unless you turn on [the local network](#what-others-in-your-network-can-see-and-do), use `allow_http`, or are [pairing](#what-others-in-your-network-can-see-and-do).
- **To the devices of your Tailscale network that the rules allow:** without a key, only `/api/health`, which just says that it works, and errors. After several wrong keys, the next ones are rejected for a while, and only the right key is accepted. The size and the duration of the requests are limited.
- **To Tailscale:** the names, addresses and connection times of your devices. The content is encrypted between the 3DS and the PC, also when it goes through one of its relays.

Over Tailscale, the app writes the key only in a connection that is already open inside the encrypted tunnel, so it is never sent to another address, or if the console was removed from the network. In the local network, it writes it only after the other end has shown in the TLS handshake that it has the secret of that key. Only `allow_http` sends it unencrypted.

### Controls

The first screen is **Computers**, with the computers of `config.txt` in two parts:

- **Local network:** first the ones of `config.txt` that answer on this Wi-Fi ("Encrypted"), and then the ones with `allow_http=yes` ("Not encrypted"). See [Local network](#local-network).
- **Tailscale:** the ones with a Tailscale address. The console joins the network only when you choose one of them.

Nothing connects until you choose one. An unencrypted one is never selected by itself. The top screen says if the selected one is connected, or why it could not be.

| Button | Computers |
| --- | --- |
| D-pad or circle pad | Move |
| L / R | Page |
| A | Connect and show its repos |
| B | Cancel while it connects |
| X | Read `config.txt` again and search the local network again |
| Y | [Pair](#pairing-at-home) with a PC |

While pairing, the app shows the PIN, never the keys:

| Pairing screen | Buttons |
| --- | --- |
| Looking for the PC | B: cancel |
| PIN | B: cancel. X: another PC, if more than one is pairing |
| The PC accepted | A: save, only if the PC says that the PIN is right. B: cancel |
| Name already in `config.txt` | A: replace its key. B: cancel |
| Telling the PC | |
| Paired | A or B: go back to the computers |
| Failed | X: try again. B: go back |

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

(1) Only in a repo where the device [can commit](#letting-a-device-commit). If it can commit in other repos but not in the selected one, the list of repos says "Read only".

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
- **If the server is stopped** while it commits, a commit that has not changed the repo yet is given up and the app says that it was not made. One that is already changing it ends first. Ctrl+C a second time, or a second `SIGTERM`, ends the server at once.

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
| [Mbed TLS](https://github.com/Mbed-TLS/mbedtls) 4.1 LTS | Connection to the relays and in the local network | Apache-2.0 |

The changes to libts3ds let every wait be cancelled, verify the relays with the current Mbed TLS, take the time from Tailscale and use the relay of the PC.

## API

Every route except `/api/health` needs the header `Authorization: Bearer <key>`. In the local network, the same API answers over TLS 1.2 with a pre-shared key, and the header has to be of the same device as the handshake. All the examples use these variables:

```bash
GITAWAY=http://127.0.0.1:8420
read -rs KEY  # paste the key and press Enter
```

Errors are `{ "message": "..." }`. Those of status 409, the 403 and the 503 of a stopping server also have a `code`.

| Status | Meaning |
| --- | --- |
| 400 | A parameter or the body is missing or not valid |
| 401 | The key is missing or wrong |
| 403 | The device can only read, or can't commit in this repo (`read-only`) |
| 404 | The repo, file or commit does not exist, or the route |
| 409 | The commit was not made. See [the codes](#codes-of-a-refused-commit) |
| 413 | The body is bigger than 32 KiB, sent in chunks, or in a request that can't have one |
| 429 | Too many requests with a wrong key. See `Retry-After` |
| 500 | Something failed on the server. The detail is only in its console |
| 503 | The server is busy with 4 requests, or it is stopping (`stopping`): nothing was committed. Try again |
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
{ "repos": [{ "id": "90fbbc34e82a", "name": "website", "branch": "main", "canWrite": true }], "truncated": false, "canWrite": true }
```

- `id`: identifies the repo in the other routes. It does not change unless the repo or its root is moved.
- `name`: path from the root.
- `branch`: `null` with a detached HEAD.
- `canWrite` of a repo: if this device can commit in it.
- `canWrite` of the response: if it can commit in any of them. With `"write": true`, also when there are none.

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

Says if a commit can be made, before writing its message. Only for a device that can write in that repo, as the next two routes.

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

- A device with [`write`](#letting-a-device-commit) can commit, so this is not a read-only server.
- Ignored files, such as a `.env` in `.gitignore`, are not listed among the changes. An untracked file that is not ignored is. A file that was committed once can be read in the history, even if it is ignored or deleted now.
- Git runs without external diffs, converters or filters. With Git LFS, some files may appear as modified when they are not.

## Similar projects

- [Pocket Diff](https://github.com/hideuch/pocket-diff): views the PC's git diffs in a phone browser over Tailscale. gitaway differs in that its client is a 3DS app, that it can commit, and in that, as a goal, it will also support editing files and more git operations.

## License

[MIT](LICENSE)
