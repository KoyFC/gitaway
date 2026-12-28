# The 3DS app

How to build the app, what goes in its `config.txt`, how to use it and what it can't do.

- [Build and install](#build-and-install)
- [config.txt](#configtxt)
- [Controls](#controls)
- [Committing](#committing)
- [Limits](#limits)
- [What can't be committed](#what-cant-be-committed)

## Build and install

You need a 3DS that can run homebrew, and [the tools to build the app](../README.md#requirements).

Build it with `make` in `3ds/`, copy `3ds/gitaway.3dsx` to `/3ds/gitaway.3dsx` on the SD card, and open gitaway from the Homebrew Launcher. The other commands are in [Development](development.md#commands).

## config.txt

The app keeps its computers in `/3ds/gitaway/config.txt`, on the SD card. [Pairing](connection.md#pairing-at-home) writes it. To write it by hand, see [Tailscale without pairing](connection.md#on-the-sd-card). There are examples for [the local network](connection.md#on-the-console), for [Tailscale](connection.md#on-the-sd-card) and for [several computers](connection.md#several-computers).

- Each computer has its own block, which starts with `computer=` and the name to show.
- A name has up to 32 characters, and two computers can't share a name or a key.
- With blocks, every `server`, `key` and `allow_http` line goes below a `computer` line. A file without them is one computer, named "PC".
- In a block, `server` is optional. A computer without it is only reached in [the local network](connection.md#local-network).
- `server` must be an IPv4 address, not a name. The app never shows the address or the keys on screen. The port is optional: 8420 by default.
- `tailscale_key` goes at the top, only until the console has [joined Tailscale](connection.md#on-the-sd-card).
- `allow_http=yes` accepts an [unencrypted connection](connection.md#unencrypted-connection-allow_http).

## Controls

- [Computers](#computers)
- [Repos, changes and history](#repos-changes-and-history)
- [Diffs](#diffs)

### Computers

The first screen is **Computers**, with the computers of `config.txt` in two parts:

- **Local network:** first the ones of `config.txt` that answer on this Wi-Fi ("Encrypted"), and then the ones with `allow_http=yes` ("Not encrypted"). See [Local network](connection.md#local-network).
- **Tailscale:** the ones with a Tailscale address. The console joins the network only when you choose one of them.

Nothing connects until you choose one. An unencrypted one is never selected by itself. The top screen says if the selected one is connected, or why it could not be.

| Button | Computers |
| --- | --- |
| D-pad or circle pad | Move |
| L / R | Page |
| A | Connect and show its repos |
| B | Cancel while it connects |
| X | Read `config.txt` again and search the local network again |
| Y | [Pair](connection.md#pairing-at-home) with a PC |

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

B in the list of repos goes back to the computers. What was loaded stays, so choosing the same one in the same way is immediate.

There is no search in the background: after closing the lid or changing of Wi-Fi, press X. A search closes the connection and leaves Tailscale, so the next connection over it joins again. What you had checked, your messages and the commits without an answer are kept for each computer.

### Repos, changes and history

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

(1) Only in a repo where the device [can commit](server.md#letting-a-device-commit). If it can commit in other repos but not in the selected one, the list of repos says "Read only".

In Changes and in the files of a commit, the top screen shows a preview of the diff of the selected file, and A opens it in full screen.

- The preview arrives when you stop on a file, and in Changes it is loaded again when the file changes.
- The last ones are kept, up to 32 or 1 MiB, so going back to a file loads nothing.
- In the files of a commit, the first row is **Message**, which shows the message instead.

You can also touch a row to select it, and touch it again to open it. In Changes, touch the box of a file to check or uncheck it, or the first row to check or uncheck all of them.

While something loads, B cancels it. After an error, X tries again (in Computers, A does, and X reads `config.txt` and searches again), except when the server refuses a commit before the review ("Can't commit"): then B goes back.

The list of changes and its diffs reload by themselves every 5 seconds, without losing your place. On a slow network, or after an error, they wait longer, up to a minute.

The list of repos and the history only reload with X. The history also reloads when you come back to its tab after a new commit or a change of branch that the list of changes has seen.

The letters in the lists are: `A` added, `M` modified, `D` deleted, `R` renamed, `T` type changed, `U` conflicted and `?` untracked.

The history shows the newest commits first, and asks for older ones as you move down. If that fails, press Down to try again.

A title such as `feat(ui): ...` ([Conventional Commits](https://www.conventionalcommits.org)) is shown with its type in a colored badge, as in Desktop Plus, also when you review a commit; the message itself does not change.

### Diffs

In a diff:

| Button | Action |
| --- | --- |
| D-pad | Scroll |
| Circle pad | Scroll faster |
| L / R | Previous / next page |
| SELECT | Check or uncheck the file, only in a diff of Changes (1) |
| X | Reload |
| B | Back |

(1) Only in a repo where the device [can commit](server.md#letting-a-device-commit).

The code is colored by the name of the file: C and C++, C#, Java, Kotlin, JavaScript and TypeScript, Python, Go, Rust, shell, JSON, YAML, TOML, CSS, SQL, Makefile and CMake. Other files, such as HTML and Markdown, have no colors in their code.

The colors are a guess from the lines of the diff: a comment or a long string that was opened before the shown part is not detected, so its lines look like code. The end of such a string can also look like the start of another one, and then the code after it has the color of a string.

## Committing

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

What goes in a commit, what happens to what was already staged and how to recover it, and what happens if the server is stopped: see [How a commit works](development.md#how-a-commit-works).

## Limits

- The Tailscale library of the console is a young unofficial project. It is not made or reviewed by Tailscale.
- Joining the network takes a few seconds when you first connect, and again when you choose another computer. Networks that need a web page to log in don't work.
- Very big diffs and lines are cut by the server, and the app shows a warning.
- Characters that are not in the font of the console, such as emojis, are shown as a replacement symbol.
- Control characters are shown like in git: `^M` at the end of a line is a Windows line ending.
- Only 200 files of a repo are listed (less with very long paths), and only listed files can be committed.
- The history lists up to 500 commits. A message is shown up to what fits on the top screen, and a commit lists up to 200 files.
- A message written on the console can have up to 500 characters. Messages are lost when the app closes, and so is what you had checked.
- A commit can't be changed or undone from the console.

## What can't be committed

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
