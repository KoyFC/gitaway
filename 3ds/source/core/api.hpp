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
};

struct RepoList
{
	std::vector<Repo> repos;
	bool truncated = false;
};

struct ChangedFile
{
	std::string path;
	// Only for renamed files
	std::optional<std::string> oldPath;
	// Empty if there is nothing to see on that side
	std::optional<FileState> staged;
	std::optional<FileState> unstaged;
};

struct RepoStatus
{
	std::optional<std::string> branch;
	std::vector<ChangedFile> files;
	uint32_t total = 0;
	bool truncated = false;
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
};

std::string reposTarget();
std::string statusTarget(const std::string& repoId);
std::string diffTarget(const std::string& repoId, const std::string& path, bool staged);

// They return false if the response is not what the README says
bool parseRepoList(std::string_view json, RepoList& out);
bool parseRepoStatus(std::string_view json, RepoStatus& out);
bool parseFileDiff(std::string_view json, FileDiff& out);

// The message of an error response, or an empty string if there isn't one
std::string parseErrorMessage(std::string_view json);

// Encodes everything but letters, digits and "-._~", so it is safe in a query
std::string percentEncode(std::string_view text);
