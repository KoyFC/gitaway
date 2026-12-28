# API

The routes of the server, with their responses, limits and errors.

- [Errors](#errors)
- [`GET /api/health`](#get-apihealth), [`GET /api/repos`](#get-apirepos), [`GET /api/status`](#get-apistatus), [`GET /api/diff`](#get-apidiff)
- [`GET /api/commit`](#get-apicommit), [`POST /api/commit`](#post-apicommit), [`POST /api/commit/cancel`](#post-apicommitcancel), [Codes of a refused commit](#codes-of-a-refused-commit)
- [`GET /api/history`](#get-apihistory), [`GET /api/history/commit`](#get-apihistorycommit), [`GET /api/history/diff`](#get-apihistorydiff)
- [Good to know](#good-to-know)

Every route except `/api/health` needs the header `Authorization: Bearer <key>`. In the local network, the same API answers over TLS 1.2 with a pre-shared key, and the header has to be of the same device as the handshake. All the examples use these variables:

```bash
GITAWAY=http://127.0.0.1:8420
read -rs KEY  # paste the key and press Enter
```

## Errors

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

## `GET /api/health`

```bash
curl "$GITAWAY/api/health"
```

## `GET /api/repos`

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

## `GET /api/status`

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

## `GET /api/diff`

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

## `GET /api/commit`

Says if a commit can be made, before writing its message. Only for a device that can write in that repo, as the next two routes.

```bash
SNAPSHOT=0d6be46dff75c2317f88437283de7d25  # from /api/status
curl -H "Authorization: Bearer $KEY" "$GITAWAY/api/commit?repo=$ID&snapshot=$SNAPSHOT"
```

```json
{ "branch": "main" }
```

## `POST /api/commit`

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

## `POST /api/commit/cancel`

Stops a commit if it has not been made, and says if it was.

```bash
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" "$GITAWAY/api/commit/cancel" \
  -d "{\"repo\":\"$ID\",\"operation\":\"$OPERATION\"}"
```

```json
{ "hash": "d7761ad" }
```

`hash` is `null` if the commit was not made. After that, the server refuses that operation until it is restarted.

## Codes of a refused commit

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

## `GET /api/history`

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

## `GET /api/history/commit`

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

## `GET /api/history/diff`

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

## Good to know

- A device with [`write`](server.md#letting-a-device-commit) can commit, so this is not a read-only server.
- Ignored files, such as a `.env` in `.gitignore`, are not listed among the changes. An untracked file that is not ignored is. A file that was committed once can be read in the history, even if it is ignored or deleted now.
- Git runs without external diffs, converters or filters. With Git LFS, some files may appear as modified when they are not.
