#include "config_file.hpp"

#include "config.hpp"
#include "config_edit.hpp"

#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <sys/stat.h>
#include <utility>

namespace {

constexpr char CONFIG_NAME[] = "config.txt";
constexpr char NEW_NAME[] = "config.new";
constexpr char BACKUP_NAME[] = "config.bak";

// If an errno says that the file, or its folder, is not there. libctru leaves the results of
// the console that it does not know as they are, and these bits of them say "not found".
constexpr bool isMissing(int error)
{
	return error == ENOENT || (static_cast<uint32_t>(error) >> 21 & 0x3F) == 4;
}

static_assert(isMissing(static_cast<int>(0xC8804471)) && !isMissing(EACCES) && !isMissing(EIO));

} // namespace

ConfigFile::Status ConfigFile::read(std::string& text) const
{
	text.clear();
	const std::string path = getPath(CONFIG_NAME);
	const std::string backup = getPath(BACKUP_NAME);
	FILE* file = fopen(path.c_str(), "rb");
	if (!file && !isMissing(errno))
		return Status::Failed;
	if (!file)
	{
		// A write stopped after moving the old one away. It is opened first, as the
		// error of a missing file is surer from that than from rename().
		FILE* old = fopen(backup.c_str(), "rb");
		if (!old)
		{
			if (!isMissing(errno))
				return Status::Failed;
			// It never was the config, as there was none before it
			remove(getPath(NEW_NAME).c_str());
			return Status::Missing;
		}
		fclose(old);
		if (rename(backup.c_str(), path.c_str()) != 0)
			return Status::Failed;
		file = fopen(path.c_str(), "rb");
		if (!file)
			return Status::Failed;
	}

	char data[MAX_CONFIG_BYTES];
	const size_t size = fread(data, 1, sizeof(data), file);
	const bool isRead = !ferror(file);
	fclose(file);
	if (!isRead)
		return Status::Failed;
	text.assign(data, size);
	// Only now that config.txt is known to be there. They have keys.
	remove(backup.c_str());
	remove(getPath(NEW_NAME).c_str());
	return Status::Found;
}

bool ConfigFile::write(std::string_view text) const
{
	const std::string path = getPath(CONFIG_NAME);
	const std::string newPath = getPath(NEW_NAME);
	const std::string backup = getPath(BACKUP_NAME);
	// They can be there already, which the next steps tell apart from a failure
	mkdir(folder.substr(0, folder.find_last_of('/')).c_str(), 0777);
	mkdir(folder.c_str(), 0777);

	FILE* file = fopen(newPath.c_str(), "wb");
	if (!file)
		return false;
	bool isWritten = fwrite(text.data(), 1, text.size(), file) == text.size();
	isWritten = fflush(file) == 0 && isWritten;
	isWritten = fclose(file) == 0 && isWritten;

	FILE* old = fopen(path.c_str(), "rb");
	const bool hasOld = old != nullptr;
	const bool isUnknown = !hasOld && !isMissing(errno);
	if (old)
		fclose(old);
	if (!isWritten || isUnknown)
	{
		remove(newPath.c_str());
		return false;
	}
	// rename() can't be counted on to replace a file on the SD card
	if (hasOld)
	{
		// An old one is of no use while config.txt is there
		remove(backup.c_str());
		if (rename(path.c_str(), backup.c_str()) != 0)
		{
			remove(newPath.c_str());
			return false;
		}
	}
	if (rename(newPath.c_str(), path.c_str()) != 0)
	{
		// If this fails too, the next read() tries again
		if (hasOld)
			rename(backup.c_str(), path.c_str());
		remove(newPath.c_str());
		return false;
	}
	remove(backup.c_str());
	return true;
}

SaveResult saveComputer(const ConfigFile& file, std::string_view name, std::string_view key, bool canReplace)
{
	std::string text;
	if (file.read(text) == ConfigFile::Status::Failed)
		return {SaveResult::Status::Failed, "config.txt could not be read, so nothing was written."};
	ConfigEdit edit = addComputer(text, name, key, canReplace);
	if (edit.status == ConfigEdit::Status::NeedsReplace)
		return {SaveResult::Status::NeedsReplace, ""};
	if (edit.status != ConfigEdit::Status::Added)
		return {SaveResult::Status::Failed, std::move(edit.problem)};
	if (!file.write(edit.text))
		return {SaveResult::Status::Failed,
			"config.txt could not be written. Check that the SD card is not locked or full."};
	return {SaveResult::Status::Saved, ""};
}
