# Roadmap

What is planned and not built yet.

## Platforms

- **Planned:** Switch, phone, tablet and PC.

## Editing files

Not possible yet. As a goal, gitaway will also support editing files and more git operations.

## A central server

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

## More for the service

[Running it as a service](server.md#run-it-as-a-service) and [its page](server.md#the-web-page) work on Linux. Not built yet:

- **A computer without a screen:** the page can give write permission, so only the PC itself can open it. Such a computer needs another safe way in, still to be decided.
- **A tray icon** to see if it is running and to open the page.
- **A package that does not need Node** installed.

A full native interface is not planned, as it would repeat the web page.
