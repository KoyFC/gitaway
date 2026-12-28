#pragma once

#include <string>
#include <string_view>

// config.txt on the SD card. It is replaced through "config.new" and "config.bak", so that
// after a crash at any point there is still a whole one to read.
class ConfigFile
{
public:
	enum class Status
	{
		Found,
		Missing,
		// It can be there, so nothing must be written over it
		Failed,
	};

	explicit ConfigFile(std::string folder) : folder(std::move(folder)) {}

	// The text has MAX_CONFIG_BYTES if the file is that long or longer. It also cleans up
	// after a write that did not end.
	Status read(std::string& text) const;
	// Only after a read() that did not fail. false if config.txt is still as it was.
	bool write(std::string_view text) const;

private:
	std::string getPath(const char* name) const { return folder + "/" + name; }

	std::string folder;
};

struct SaveResult
{
	enum class Status
	{
		Saved,
		// There is a computer with that name, and it can only be changed with canReplace
		NeedsReplace,
		Failed,
	};

	Status status = Status::Failed;
	// Only with Failed. It never includes a key.
	std::string problem;
};

// Adds a computer to config.txt, or changes its key, and creates the file if there is none
SaveResult saveComputer(const ConfigFile& file, std::string_view name, std::string_view key, bool canReplace);
