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

void readOptionalState(JsonReader& reader, std::optional<FileState>& out)
{
	std::optional<std::string> text;
	readOptionalString(reader, text);
	out.reset();
	if (text)
		out = toFileState(*text);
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
		else
			reader.skipValue();
	}
	return !repo.id.empty() && !repo.name.empty();
}

bool readChangedFile(JsonReader& reader, ChangedFile& file)
{
	std::string key;
	reader.enterObject();
	while (reader.nextKey(key))
	{
		if (key == "path")
			reader.readString(file.path);
		else if (key == "oldPath")
			readOptionalString(reader, file.oldPath);
		else if (key == "staged")
			readOptionalState(reader, file.staged);
		else if (key == "unstaged")
			readOptionalState(reader, file.unstaged);
		else
			reader.skipValue();
	}
	return !file.path.empty() && (file.staged || file.unstaged);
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

std::string diffTarget(const std::string& repoId, const std::string& path, bool staged)
{
	return "/api/diff?repo=" + percentEncode(repoId) + "&path=" + percentEncode(path)
		+ "&staged=" + (staged ? "true" : "false");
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
		else
		{
			reader.skipValue();
		}
	}
	return reader.finish() && hasKind && (out.kind != DiffKind::Text || out.patch);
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
