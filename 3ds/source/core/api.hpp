#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// The routes and responses of the server. See "API" in the README.

// Unknown is any value that this version of the client doesn't know
enum class FileState
{
	Added,
	Modified,
	Deleted,
	Renamed,
	TypeChange,
	Untracked,
	Conflicted,
	Unknown,
};

enum class DiffKind
{
	Text,
	Binary,
	Symlink,
	Submodule,
	Conflict,
	Unknown,
};

struct Repo
{
	std::string id;
	std::string name;
	// Empty with a detached HEAD
	std::optional<std::string> branch;
	// If this device can commit in it. An older server does not say it.
	std::optional<bool> canWrite;
};

struct RepoList
{
	std::vector<Repo> repos;
	bool truncated = false;
	// If this device can commit in any repo
	bool canWrite = false;

	// An older server only says it for all of them at once
	bool canWriteIn(const Repo& repo) const { return repo.canWrite.value_or(canWrite); }
};

struct ChangedFile
{
	std::string path;
	// Only for renamed files
	std::optional<std::string> oldPath;
	// Compared with the last commit
	FileState status = FileState::Unknown;
	// Sent back to commit what was seen
	std::string version;
	// Why it can't go in a commit, as a code of the server
	std::optional<std::string> blocked;
};

struct RepoStatus
{
	std::optional<std::string> branch;
	std::vector<ChangedFile> files;
	uint32_t total = 0;
	bool truncated = false;
	// The branch and its commit, sent back to commit what was seen
	std::string snapshot;
};

struct FileDiff
{
	std::string path;
	std::optional<std::string> oldPath;
	FileState status = FileState::Unknown;
	DiffKind kind = DiffKind::Unknown;
	// Only for text. Empty if the content did not change.
	std::optional<std::string> patch;
	bool truncated = false;
	std::string version;
};

// A commit of the history
struct CommitInfo
{
	std::string hash;
	std::string shortHash;
	// The first paragraph of the message
	std::string summary;
	std::string author;
	std::string date;
};

struct HistoryPage
{
	std::vector<CommitInfo> commits;
	bool hasMore = false;
};

struct CommitDetails
{
	CommitInfo info;
	// The rest of the message
	std::string body;
	bool isMessageCut = false;
	// Without version or blocked
	std::vector<ChangedFile> files;
	uint32_t total = 0;
	bool truncated = false;
};

// Where a commit would go
struct CommitPreview
{
	std::string branch;
};

std::string reposTarget();
std::string statusTarget(const std::string& repoId);
std::string diffTarget(const std::string& repoId, const std::string& path);
std::string commitTarget(const std::string& repoId, const std::string& snapshot);
// from is the first commit of the first page, empty to ask for that page
std::string historyTarget(const std::string& repoId, const std::string& from = "", size_t skip = 0);
std::string commitDetailsTarget(const std::string& repoId, const std::string& hash);
// The response is read with parseFileDiff
std::string historyDiffTarget(const std::string& repoId, const std::string& hash, const std::string& path);

// The targets and bodies of the POST requests. versions are the ones of the files to commit.
constexpr char COMMIT_POST_TARGET[] = "/api/commit";
constexpr char CANCEL_TARGET[] = "/api/commit/cancel";
std::string commitBody(const std::string& repoId, const std::string& snapshot, const std::vector<std::string>& versions,
	const std::string& message, const std::string& operation);
std::string cancelBody(const std::string& repoId, const std::string& operation);

// The text as the content of a JSON string. UTF-8 is left as it is.
std::string escapeJson(std::string_view text);

// They return false if the response is not what the README says
bool parseRepoList(std::string_view json, RepoList& out);
bool parseRepoStatus(std::string_view json, RepoStatus& out);
bool parseFileDiff(std::string_view json, FileDiff& out);
bool parseCommitPreview(std::string_view json, CommitPreview& out);
bool parseHistory(std::string_view json, HistoryPage& out);
bool parseCommitDetails(std::string_view json, CommitDetails& out);
// hash is empty if the server says that no commit was made
bool parseCommitHash(std::string_view json, std::optional<std::string>& hash);

// The message of an error response, or an empty string if there isn't one
std::string parseErrorMessage(std::string_view json);

// Encodes everything but letters, digits and "-._~", so it is safe in a query
std::string percentEncode(std::string_view text);
