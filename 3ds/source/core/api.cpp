#include "api.hpp"

#include "json_reader.hpp"

namespace {

FileState toFileState(std::string_view text)
{
	if (text == "added")
		return FileState::Added;
	if (text == "modified")
		return FileState::Modified;
	if (text == "deleted")
		return FileState::Deleted;
	if (text == "renamed")
		return FileState::Renamed;
	if (text == "typechange")
		return FileState::TypeChange;
	if (text == "untracked")
		return FileState::Untracked;
	if (text == "conflicted")
		return FileState::Conflicted;
	return FileState::Unknown;
}

DiffKind toDiffKind(std::string_view text)
{
	if (text == "text")
		return DiffKind::Text;
	if (text == "binary")
		return DiffKind::Binary;
	if (text == "symlink")
		return DiffKind::Symlink;
	if (text == "submodule")
		return DiffKind::Submodule;
	if (text == "conflict")
		return DiffKind::Conflict;
	return DiffKind::Unknown;
}

void readOptionalString(JsonReader& reader, std::optional<std::string>& out)
{
	out.reset();
	if (!reader.readNull())
		reader.readString(out.emplace());
}

bool readRepo(JsonReader& reader, Repo& repo)
{
	std::string key;
	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "id")
			reader.readString(repo.id);
		else if (key == "name")
			reader.readString(repo.name);
		else if (key == "branch")
			readOptionalString(reader, repo.branch);
		else if (key == "canWrite")
			repo.canWrite = reader.readBool();
		else
			reader.skipValue();
	}
	return !repo.id.empty() && !repo.name.empty();
}

bool readChangedFile(JsonReader& reader, ChangedFile& file)
{
	std::string key;
	std::string text;
	bool hasStatus = false;
	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "path")
			reader.readString(file.path);
		else if (key == "oldPath")
			readOptionalString(reader, file.oldPath);
		else if (key == "status")
		{
			hasStatus = true;
			reader.readString(text);
			file.status = toFileState(text);
		}
		else if (key == "version")
			reader.readString(file.version);
		else if (key == "blocked")
			readOptionalString(reader, file.blocked);
		else
			reader.skipValue();
	}
	return !file.path.empty() && hasStatus;
}

// false if the key is not one of a commit, and then its value is not read
bool readCommitMember(JsonReader& reader, const std::string& key, CommitInfo& commit)
{
	if (key == "hash")
		reader.readString(commit.hash);
	else if (key == "shortHash")
		reader.readString(commit.shortHash);
	else if (key == "summary")
		reader.readString(commit.summary);
	else if (key == "author")
		reader.readString(commit.author);
	else if (key == "date")
		reader.readString(commit.date);
	else
		return false;
	return true;
}

bool readCommit(JsonReader& reader, CommitInfo& commit)
{
	std::string key;
	reader.enterObject();
	while (reader.nextKey(key))
		if (!readCommitMember(reader, key, commit))
			reader.skipValue();
	return !commit.hash.empty();
}

// A member of an object, with its quotes
std::string jsonMember(std::string_view name, std::string_view value)
{
	return "\"" + std::string(name) + "\":\"" + escapeJson(value) + "\"";
}

} // namespace

std::string reposTarget()
{
	return "/api/repos";
}

std::string statusTarget(const std::string& repoId)
{
	return "/api/status?repo=" + percentEncode(repoId);
}

std::string diffTarget(const std::string& repoId, const std::string& path)
{
	return "/api/diff?repo=" + percentEncode(repoId) + "&path=" + percentEncode(path);
}

std::string commitTarget(const std::string& repoId, const std::string& snapshot)
{
	return "/api/commit?repo=" + percentEncode(repoId) + "&snapshot=" + percentEncode(snapshot);
}

std::string historyTarget(const std::string& repoId, const std::string& from, size_t skip)
{
	const std::string target = "/api/history?repo=" + percentEncode(repoId);
	return from.empty() ? target : target + "&from=" + percentEncode(from) + "&skip=" + std::to_string(skip);
}

std::string commitDetailsTarget(const std::string& repoId, const std::string& hash)
{
	return "/api/history/commit?repo=" + percentEncode(repoId) + "&commit=" + percentEncode(hash);
}

std::string historyDiffTarget(const std::string& repoId, const std::string& hash, const std::string& path)
{
	return "/api/history/diff?repo=" + percentEncode(repoId) + "&commit=" + percentEncode(hash)
		+ "&path=" + percentEncode(path);
}

std::string commitBody(const std::string& repoId, const std::string& snapshot, const std::vector<std::string>& versions,
	const std::string& message, const std::string& operation)
{
	std::string files;
	for (const std::string& version : versions)
		files += (files.empty() ? "\"" : ",\"") + escapeJson(version) + "\"";
	return "{" + jsonMember("repo", repoId) + "," + jsonMember("snapshot", snapshot) + ",\"files\":[" + files + "],"
		+ jsonMember("message", message) + "," + jsonMember("operation", operation) + "}";
}

std::string cancelBody(const std::string& repoId, const std::string& operation)
{
	return "{" + jsonMember("repo", repoId) + "," + jsonMember("operation", operation) + "}";
}

std::string escapeJson(std::string_view text)
{
	static constexpr char HEX[] = "0123456789ABCDEF";
	std::string out;

	for (const char c : text)
	{
		// char can be signed, and the bytes of UTF-8 are not controls
		const uint8_t byte = static_cast<uint8_t>(c);
		if (c == '"' || c == '\\')
		{
			out += '\\';
			out += c;
		}
		else if (byte < 0x20 || byte == 0x7F)
		{
			out += "\\u00";
			out += HEX[byte >> 4];
			out += HEX[byte & 0x0F];
		}
		else
		{
			out += c;
		}
	}
	return out;
}

bool parseRepoList(std::string_view json, RepoList& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;
	bool hasRepos = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "repos")
		{
			hasRepos = true;
			reader.enterArray();
			while (reader.nextItem())
				if (!readRepo(reader, out.repos.emplace_back()))
					return false;
		}
		else if (key == "truncated")
		{
			out.truncated = reader.readBool();
		}
		else if (key == "canWrite")
		{
			out.canWrite = reader.readBool();
		}
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasRepos;
}

bool parseRepoStatus(std::string_view json, RepoStatus& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;
	bool hasFiles = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "branch")
		{
			readOptionalString(reader, out.branch);
		}
		else if (key == "files")
		{
			hasFiles = true;
			reader.enterArray();
			while (reader.nextItem())
				if (!readChangedFile(reader, out.files.emplace_back()))
					return false;
		}
		else if (key == "total")
		{
			out.total = reader.readUnsigned();
		}
		else if (key == "truncated")
		{
			out.truncated = reader.readBool();
		}
		else if (key == "snapshot")
		{
			reader.readString(out.snapshot);
		}
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasFiles;
}

bool parseFileDiff(std::string_view json, FileDiff& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;
	std::string text;
	bool hasKind = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "path")
		{
			reader.readString(out.path);
		}
		else if (key == "oldPath")
		{
			readOptionalString(reader, out.oldPath);
		}
		else if (key == "status")
		{
			reader.readString(text);
			out.status = toFileState(text);
		}
		else if (key == "kind")
		{
			hasKind = true;
			reader.readString(text);
			out.kind = toDiffKind(text);
		}
		else if (key == "patch")
		{
			readOptionalString(reader, out.patch);
		}
		else if (key == "truncated")
		{
			out.truncated = reader.readBool();
		}
		else if (key == "version")
		{
			reader.readString(out.version);
		}
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasKind && (out.kind != DiffKind::Text || out.patch);
}

bool parseCommitPreview(std::string_view json, CommitPreview& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "branch")
			reader.readString(out.branch);
		else
			reader.skipValue();
	}
	return reader.finish() && !out.branch.empty();
}

bool parseHistory(std::string_view json, HistoryPage& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;
	bool hasCommits = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "commits")
		{
			hasCommits = true;
			reader.enterArray();
			while (reader.nextItem())
				if (!readCommit(reader, out.commits.emplace_back()))
					return false;
		}
		else if (key == "hasMore")
		{
			out.hasMore = reader.readBool();
		}
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasCommits;
}

bool parseCommitDetails(std::string_view json, CommitDetails& out)
{
	out = {};
	JsonReader reader(json);
	std::string key;
	bool hasFiles = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (readCommitMember(reader, key, out.info))
			continue;
		if (key == "body")
		{
			reader.readString(out.body);
		}
		else if (key == "messageTruncated")
		{
			out.isMessageCut = reader.readBool();
		}
		else if (key == "files")
		{
			hasFiles = true;
			reader.enterArray();
			while (reader.nextItem())
				if (!readChangedFile(reader, out.files.emplace_back()))
					return false;
		}
		else if (key == "total")
		{
			out.total = reader.readUnsigned();
		}
		else if (key == "truncated")
		{
			out.truncated = reader.readBool();
		}
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasFiles && !out.info.hash.empty();
}

bool parseCommitHash(std::string_view json, std::optional<std::string>& hash)
{
	hash.reset();
	JsonReader reader(json);
	std::string key;
	bool hasHash = false;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "hash")
		{
			hasHash = true;
			readOptionalString(reader, hash);
		}
		else
		{
			reader.skipValue();
		}
	}
	const bool isValid = reader.finish() && hasHash && (!hash || !hash->empty());
	if (!isValid)
		hash.reset();
	return isValid;
}

std::string parseErrorMessage(std::string_view json)
{
	JsonReader reader(json);
	std::string key;
	std::string message;

	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "message")
			reader.readString(message);
		else
			reader.skipValue();
	}
	return reader.finish() ? message : "";
}

std::string percentEncode(std::string_view text)
{
	static constexpr char HEX[] = "0123456789ABCDEF";
	std::string out;

	for (const char c : text)
	{
		const bool isLetter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
		const bool isDigit = c >= '0' && c <= '9';
		if (isLetter || isDigit || c == '-' || c == '.' || c == '_' || c == '~')
		{
			out += c;
			continue;
		}
		const uint8_t byte = static_cast<uint8_t>(c);
		out += '%';
		out += HEX[byte >> 4];
		out += HEX[byte & 0x0F];
	}
	return out;
}
