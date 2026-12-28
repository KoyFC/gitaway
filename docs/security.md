# Security

What gitaway exposes, what it protects from and what it does not, and what to do if something leaks.

- [What is exposed](#what-is-exposed)
- [How the key travels](#how-the-key-travels)
- [What the page protects](#what-the-page-protects)
- [What others in your network can see and do](#what-others-in-your-network-can-see-and-do)
- [Keep `config.json` private](#keep-configjson-private)
- [If you lose the console](#if-you-lose-the-console)

## What is exposed

- **To the Internet:** nothing.
- **When:** while the server runs. [As a service](server.md#run-it-as-a-service), that is all the time that you are logged in, also the local network if it is on; with linger, all the time that the PC is on.
- **To other users and programs of this PC:** the API, which needs a key, and [the local page](server.md#the-web-page), which needs a session.
- **To your local network:** nothing, unless you turn on [the local network](#what-others-in-your-network-can-see-and-do), use `allow_http`, or are [pairing](#what-others-in-your-network-can-see-and-do).
- **To the devices of your Tailscale network that the rules allow:** without a key, only `/api/health`, which just says that it works, and errors. After several wrong keys, the next ones are rejected for a while, and only the right key is accepted. The size and the duration of the requests are limited.
- **To Tailscale:** the names, addresses and connection times of your devices. The content is encrypted between the 3DS and the PC, also when it goes through one of its relays.

## How the key travels

Over Tailscale, the app writes the key only in a connection that is already open inside the encrypted tunnel, so it is never sent to another address, or if the console was removed from the network. In the local network, it writes it only after the other end has shown in the TLS handshake that it has the secret of that key. Only `allow_http` sends it unencrypted.

## What the page protects

[The page](server.md#the-web-page) is only for this PC.

| It protects from | How |
| --- | --- |
| Other websites that you visit | The page only answers to its own address, and refuses requests that come from another site |
| Other users of this PC | The link is only given through a folder that only you can open, and nothing else is answered without a session |
| A forwarded port | Nothing but the files of the page, without any data, is answered without a session |

It does **not** protect from programs that run as your user, or from root: they can ask for a link, and they can already edit `config.json`.

**Never forward port 8423.**

## What others in your network can see and do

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

## Keep `config.json` private

`config.json` only has the hash of each key, and the API does not accept it. **But in the local network, the hash is enough to pass for your PC.** Whoever can read that file and is in a network with your console can make the console send them the key, and then use it. Don't put the file in shared dotfiles or in backups that others can read.

If it may have leaked, change the key, by [pairing again](connection.md#pairing-again):

1. Run `npm run pair` on that PC, or pair from its page. Give the console the **same name** as before, such as `3ds`, and answer yes to replacing its key. With another name, the old key would keep working. It asks again if the console can commit.
2. On the console, press Y, type the PIN on the PC, and press A. It then asks to replace the computer with the name of the PC: press A again. If it does not ask, it has added a second one: see [pairing again](connection.md#pairing-again).

When the PC says `Paired`, the old key stops working, with no restart. By hand, delete the device from `devices`, run `npm run device:add -- 3ds`, give it the same `write` as before, if it had one, and put the new key in `config.txt`.

## If you lose the console

The SD card has the keys of the device and the identity of the console, all unencrypted. Revoke them:

1. First the keys: on **each computer** of `config.txt`, one by one, press **Revoke** in [the page](server.md#the-web-page), or delete the device from `~/.config/gitaway/config.json`. A running server refuses its next request, with no restart. Delete only the device, not the file: without it, or with a mistake in it, the server keeps the previous one, and says `Keeping the previous config`. In your local network, this is the only step that stops the console.
2. Then, if it used Tailscale: in [Machines](https://console.tailscale.com/admin/machines), remove `gitaway-3ds`. It can't reach your computers through Tailscale any more.

To use it again, or another console, delete `/3ds/gitaway/tailscale.state`, and [pair](connection.md#pairing-at-home) or [repeat the steps](connection.md#tailscale) with new keys.

Until you revoke them, whoever has the SD card can, while the PC is on and they can reach it:

- **With any key, also a read-only one:** read the changes of your repos and the whole history of the branch that is checked out in each one, including what was merged into it. That includes passwords or keys that were committed once and deleted in a later commit.
- **With a key that can write:** in the repos where it can, also create commits with your name, from the changes that are already in your repos. They are signed if git signs your commits and the signing key is unlocked.

A key that can write can't edit files, push, discard your changes on the disk or run your git hooks. It can replace [a version that you had added with git](development.md#how-a-commit-works).
