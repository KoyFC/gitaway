#include "check.hpp"
#include "config.hpp"
#include "config_file.hpp"

#include <cstdio>
#include <cstdlib>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace {

// A temporary folder, with the one of the config still to be made in it
struct Folder
{
	Folder()
	{
		char path[] = "/tmp/gitaway-config-XXXXXX";
		CHECK(mkdtemp(path) != nullptr);
		root = path;
		folder = root + "/3ds/gitaway";
	}
	~Folder()
	{
		const std::string command = "chmod -R u+rwx '" + root + "' && rm -rf '" + root + "'";
		CHECK(system(command.c_str()) == 0);
	}

	void make() const
	{
		mkdir((root + "/3ds").c_str(), 0700);
		mkdir(folder.c_str(), 0700);
	}

	std::string path(const char* name) const { return folder + "/" + name; }

	void write(const char* name, const std::string& text) const
	{
		FILE* file = fopen(path(name).c_str(), "wb");
		CHECK(file != nullptr);
		fwrite(text.data(), 1, text.size(), file);
		fclose(file);
	}

	bool has(const char* name) const { return access(path(name).c_str(), F_OK) == 0; }

	std::string root;
	std::string folder;
};

std::string readText(const ConfigFile& file, ConfigFile::Status expected)
{
	std::string text = "before";
	CHECK(file.read(text) == expected);
	return text;
}

void testWrites()
{
	Folder folder;
	const ConfigFile file(folder.folder);
	CHECK(readText(file, ConfigFile::Status::Missing).empty());
	// Its folders are made
	CHECK(file.write("first"));
	CHECK(readText(file, ConfigFile::Status::Found) == "first");
	CHECK(file.write("second"));
	CHECK(readText(file, ConfigFile::Status::Found) == "second");
	CHECK(!folder.has("config.new") && !folder.has("config.bak"));
}

// What a crash at each step of a write leaves
void testLeftovers()
{
	{
		// While writing the new one
		Folder folder;
		folder.make();
		folder.write("config.txt", "old");
		folder.write("config.new", "ne");
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Found) == "old");
		CHECK(!folder.has("config.new"));
	}
	{
		// With the old one moved away
		Folder folder;
		folder.make();
		folder.write("config.bak", "old");
		folder.write("config.new", "new");
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Found) == "old");
		CHECK(folder.has("config.txt") && !folder.has("config.bak") && !folder.has("config.new"));
	}
	{
		// Before removing the old one
		Folder folder;
		folder.make();
		folder.write("config.txt", "new");
		folder.write("config.bak", "old");
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Found) == "new");
		CHECK(!folder.has("config.bak"));
	}
	{
		// While writing the first one
		Folder folder;
		folder.make();
		folder.write("config.new", "ne");
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Missing).empty());
		CHECK(!folder.has("config.new"));
	}
}

void testFailures()
{
	{
		// Something that is there but can't be read, and nothing is touched
		Folder folder;
		folder.make();
		mkdir(folder.path("config.txt").c_str(), 0700);
		folder.write("config.bak", "old");
		const ConfigFile file(folder.folder);
		CHECK(readText(file, ConfigFile::Status::Failed).empty());
		CHECK(folder.has("config.bak"));
		const SaveResult result = saveComputer(file, "Desktop", "abc", false);
		CHECK(result.status == SaveResult::Status::Failed);
		CHECK(!folder.has("config.new"));
	}
	{
		// The new one can't be written
		Folder folder;
		folder.make();
		folder.write("config.txt", "old");
		mkdir(folder.path("config.new").c_str(), 0700);
		folder.write("config.new/in the way", "");
		CHECK(!ConfigFile(folder.folder).write("new"));
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Found) == "old");
	}
	{
		// The old one can't be moved away
		Folder folder;
		folder.make();
		folder.write("config.txt", "old");
		mkdir(folder.path("config.bak").c_str(), 0700);
		folder.write("config.bak/in the way", "");
		CHECK(!ConfigFile(folder.folder).write("new"));
		CHECK(!folder.has("config.new"));
		CHECK(readText(ConfigFile(folder.folder), ConfigFile::Status::Found) == "old");
	}
}

void testSaving()
{
	Folder folder;
	const ConfigFile file(folder.folder);
	CHECK(saveComputer(file, "Desktop", "abc", false).status == SaveResult::Status::Saved);
	CHECK(readText(file, ConfigFile::Status::Found) == "computer=Desktop\nkey=abc\n");

	CHECK(saveComputer(file, "Desktop", "def", false).status == SaveResult::Status::NeedsReplace);
	CHECK(readText(file, ConfigFile::Status::Found) == "computer=Desktop\nkey=abc\n");
	CHECK(saveComputer(file, "Desktop", "def", true).status == SaveResult::Status::Saved);
	CHECK(readText(file, ConfigFile::Status::Found) == "computer=Desktop\nkey=def\n");

	const std::string tooBig = "#" + std::string(2 * MAX_CONFIG_BYTES, 'x');
	folder.write("config.txt", tooBig);
	CHECK(readText(file, ConfigFile::Status::Found).size() == MAX_CONFIG_BYTES);
	const SaveResult result = saveComputer(file, "Desktop", "abc", true);
	CHECK(result.status == SaveResult::Status::Failed && !result.problem.empty());
	struct stat info;
	CHECK(stat(folder.path("config.txt").c_str(), &info) == 0
		&& info.st_size == static_cast<off_t>(tooBig.size()));
}

} // namespace

void testConfigFile()
{
	testWrites();
	testLeftovers();
	testFailures();
	testSaving();
}
