# Connecting the console

How to pair the console with the PC, and how it reaches it at home and away from it.

- [Pairing at home](#pairing-at-home)
- [Local network](#local-network)
- [Tailscale](#tailscale)
- [Several computers](#several-computers)
- [Unencrypted connection (`allow_http`)](#unencrypted-connection-allow_http)

The console joins your Tailscale network as one more device, so it works at home and on any other Wi-Fi without changing anything. No port is opened in the router. At home, it can also connect to the PC through [the local network](#local-network), with or without Tailscale.

## Pairing at home

The console and the PC agree on a key with a 6-digit PIN. No file has to be made or edited by hand, on the SD card or on the PC. Both have to be in the same network. It is done from [the page](#pairing-from-the-page) of a running server, or [from a terminal](#pairing-from-a-terminal).

### Pairing from a terminal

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
   - **Let it commit in every repo?** Read [Letting a device commit](server.md#letting-a-device-commit) before saying yes.
4. It prints the commands that open [the firewall](#firewall). Run them in another terminal if it blocks the console, and leave `npm run pair` waiting. **From here there are 3 minutes** to type the right PIN.
5. In **Computers**, press Y. The console finds the PC and shows a PIN.
6. Type the PIN on the PC. 3 wrong ones end it.
7. When the PC says that the PIN is right, press A on the console, within 2 minutes. **Only then.** The console saves the key in `/3ds/gitaway/config.txt`, and the PC in `config.json`.
8. Pairing does not start the server. If it [runs as a service](server.md#run-it-as-a-service), it is already running. Otherwise start it from `server/`:

   ```bash
   npm run dev
   ```

   Then, on the console, leave the pairing screen and press X if the PC does not show.

If `npm run pair` ends before that, nothing was saved on the PC: run it again.

`npm run pair` and the server can run at the same time. A running server applies the new console and the folders on its own.

### Pairing from the page

With the server running, [open the page](server.md#the-web-page), which does the same as `npm run pair`:

1. If [the local network](#local-network) is off, turn it on under **Local network**.
2. Under **Devices**, give the console a name, choose what it can do ([Letting a device commit](server.md#letting-a-device-commit)) and press **Start pairing**. If there is already a device with that name, it starts with its permission, and you have to check **Replace its key**.
3. In **Computers** of the console, press Y. Type on the page the PIN that it shows, within 3 minutes. 3 wrong ones end it. If the console does not find the PC, run in a terminal the [firewall](#firewall) commands that the page shows.
4. When the page says that the PIN is right, press A on the console, within 2 minutes. **Only then.**

Only one console is paired at a time. Closing the tab does not stop it: it ends on its own, or with **Cancel pairing**. It can't run at the same time as `npm run pair`.

### Pairing again

Pairing again replaces the key when both sides agree:

- On the PC, give the console the same name and answer yes to replacing it.
- On the console, press A to replace it.

The console replaces the computer that has the name of the PC, the one that its pairing screens show. If it has that PC under another name, pairing adds a second one: move its `server` line, if any, to the new one, and delete the old one.

## Local network

At home, the console can find your PC and connect to it directly. The connection is encrypted with TLS, with a secret made from the key of the device. There is nothing new to type on the console. It is off until you turn it on in each PC, which [`npm run pair`](#pairing-at-home) does after asking.

Read [what others in your network can see and do](security.md#what-others-in-your-network-can-see-and-do), and [keep `config.json` private](security.md#keep-configjson-private): in the local network, the hash in that file is enough to pass for your PC.

### Turn it on

`npm run pair` does the first two steps, and so does **Turn on** in [the page](server.md#the-web-page). To do them by hand:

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

### Firewall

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

Port 8422 can stay open, as nothing listens there when no device is being paired. To close it:

1. Delete the rules that include it (`delete` before `allow` in ufw; `--remove-port` instead of `--add-port` in firewalld, and then `--reload`).
2. Add them again for 8421 only.

With your own `port`, 8422 may have a rule of its own, which is the only one to delete.

The server only listens while the card has a private address (`10.x.x.x`, `172.16.x.x` to `172.31.x.x` or `192.168.x.x`), and only answers the devices of that network. Until then, it prints this, and it checks again every few seconds:

```text
Local network: waiting for wlp3s0 to have a private IPv4 address
```

If another program has the port, it prints `Local network: can't listen on TCP port 8421 (EADDRINUSE). Trying again`, or the same with `UDP`.

### On the console

A `config.txt` that works with Tailscale needs no change: the computer also shows under **Local network** when it answers. A computer that you only use at home needs a `computer` line and its key, and no `server`, which is what pairing writes:

```ini
computer=Desktop
key=<device key of Desktop>
```

The app looks for your computers when it opens, and when you press X. A guest Wi-Fi, a router that keeps its devices apart (client isolation) or a VPN on the PC can stop it. Tailscale still works then.

### Turn it off

Use **Turn off** in [the page](server.md#the-web-page), or delete `lan` from `config.json`. A running server stops listening there on its own.

## Tailscale

### In the Tailscale console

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

1. [Pair the console](#pairing-at-home), or follow [Configuration](server.md#configuration) to create a key for it and choose your folders.
2. [Install it as a service](server.md#run-it-as-a-service), or start the server from `server/` with `npm run dev` or `npm start`.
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

   See [the lines of `config.txt`](3ds.md#configtxt) for what `server` accepts.

3. Open gitaway from the Homebrew Launcher, and press A on your PC under **Tailscale** in the list of computers. When it shows your repos, delete the `tailscale_key` line: the console already has its own identity, in `tailscale.state`.

## Several computers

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

- If two PCs have the same name, change the one of the first block before pairing the second, or its key is replaced.
- Each computer needs its own [server](server.md#configuration), its own key (pair with it, or run `device:add` on it) and, over Tailscale, its own `tailscale serve`. Add its address to the grant of the console too: `"dst": ["100.64.0.1", "100.64.0.2"]`.
- The key of a computer is only sent to that one. Choosing another one with Tailscale joins the network again, which takes a few seconds.

The rest of the rules of the file are in [the lines of `config.txt`](3ds.md#configtxt).

## Unencrypted connection (`allow_http`)

The console can also connect to the local address of the PC with no encryption at all: **anyone in the same network could read the key and your code, and use the key, to commit too if it can write.** It is only kept for older setups. Use [the encrypted connection](#local-network).

It needs the server started with `GITAWAY_HOST=<address of the PC>`, and a `server` with that private address and `allow_http=yes` in `config.txt`. In the list it shows as **Not encrypted**, and the app never selects it by itself. [The service](server.md#differences-from-running-it-in-a-terminal) does not use `GITAWAY_` variables, so start that server from a terminal.

To move from it to the encrypted connection:

1. [Turn the local network on](#turn-it-on), and start the server without `GITAWAY_HOST`.
2. In `config.txt`, delete `server` and `allow_http`, and put a `computer` line above the key if there is none.
3. [Change the key](security.md#keep-configjson-private), as it has travelled unencrypted.
