#include "check.hpp"
#include "config.hpp"
#include "config_edit.hpp"

#include <string>

namespace {

using Status = ConfigEdit::Status;

const std::string BOM = "\xEF\xBB\xBF";

// The text that an edit gives, which the app has to be able to read
std::string added(const std::string& text, const std::string& name, const std::string& key, bool canReplace = false)
{
	const ConfigEdit edit = addComputer(text, name, key, canReplace);
	CHECK(edit.status == Status::Added);
	CHECK(edit.problem.empty());
	Config config;
	CHECK(!parseConfig(edit.text, config));
	return edit.text;
}

std::string problemOf(const std::string& text, const std::string& name, const std::string& key, bool canReplace = false)
{
	const ConfigEdit edit = addComputer(text, name, key, canReplace);
	CHECK(edit.status == Status::Failed);
	// Nothing that could be saved by mistake
	CHECK(edit.text.empty());
	CHECK(!edit.problem.empty());
	CHECK(edit.problem.find("secret") == std::string::npos);
	return edit.problem;
}

void testNewFiles()
{
	CHECK(added("", "Desktop", "abc") == "computer=Desktop\nkey=abc\n");
	CHECK(added("", "  Desktop ", "abc") == "computer=Desktop\nkey=abc\n");
	CHECK(added(BOM, "Desktop", "abc") == BOM + "computer=Desktop\nkey=abc\n");
	CHECK(added("tailscale_key=tskey-1\n", "Desktop", "abc")
		== "tailscale_key=tskey-1\ncomputer=Desktop\nkey=abc\n");
	CHECK(added("# Mine\ntailscale_key=tskey-1", "Desktop", "abc")
		== "# Mine\ntailscale_key=tskey-1\ncomputer=Desktop\nkey=abc\n");
}

void testMoreComputers()
{
	const std::string text = "# The first\ncomputer=Laptop\nkey=old\nlater=1\n";
	CHECK(added(text, "Desktop", "abc") == text + "computer=Desktop\nkey=abc\n");
	// Without the last line break
	CHECK(added("computer=Laptop\nkey=old", "Desktop", "abc") == "computer=Laptop\nkey=old\ncomputer=Desktop\nkey=abc\n");
	CHECK(added(BOM + "computer=Laptop\r\nkey=old\r\n", "Desktop", "abc")
		== BOM + "computer=Laptop\r\nkey=old\r\ncomputer=Desktop\r\nkey=abc\r\n");
}

void testOldFormat()
{
	CHECK(added("server=100.64.0.1\nkey=old\n", "Desktop", "abc")
		== "computer=PC\nserver=100.64.0.1\nkey=old\ncomputer=Desktop\nkey=abc\n");
	// Before the first of the lines of the computer, whichever it is
	CHECK(added("# Comment\ntailscale_key=t\nallow_http=yes\nkey=old\nserver=192.168.1.2", "Desktop", "abc")
		== "# Comment\ntailscale_key=t\ncomputer=PC\nallow_http=yes\nkey=old\nserver=192.168.1.2\n"
			"computer=Desktop\nkey=abc\n");
	CHECK(added(BOM + "key = old\r\nserver=100.64.0.1\r\n", "Desktop", "abc")
		== BOM + "computer=PC\r\nkey = old\r\nserver=100.64.0.1\r\ncomputer=Desktop\r\nkey=abc\r\n");

	// Its name is PC
	const std::string text = "server=100.64.0.1\n  key =  old  \n";
	CHECK(addComputer(text, "PC", "abc", false).status == Status::NeedsReplace);
	CHECK(added(text, "PC", "abc", true) == "server=100.64.0.1\n  key =  abc  \n");
}

void testReplace()
{
	const std::string text = BOM + "# Keys\r\ncomputer = Desktop \r\nserver=100.64.0.1\r\n#key=not this\r\n"
		"key=\t old\t\r\nunknown=1\r\ntailscale_key=t\r\ncomputer=Laptop\r\nkey=other\r\n";
	const ConfigEdit edit = addComputer(text, "Desktop", "abc", false);
	CHECK(edit.status == Status::NeedsReplace);
	CHECK(edit.text.empty() && edit.problem.empty());

	std::string expected = text;
	expected.replace(expected.find("old"), 3, "abc");
	CHECK(added(text, "Desktop", "abc", true) == expected);
	std::string other = text;
	other.replace(other.find("other"), 5, "abc");
	CHECK(added(text, "Laptop", "abc", true) == other);
	// An empty value is filled in
	CHECK(added("computer=Desktop\nkey=\n", "Desktop", "abc", true) == "computer=Desktop\nkey=abc\n");
}

std::string computers(int count)
{
	std::string text;
	for (int i = 0; i < count; i++)
		text += "computer=" + std::to_string(i) + "\nkey=k" + std::to_string(i) + "\n";
	return text;
}

void testLimits()
{
	problemOf(computers(8), "Desktop", "secret");
	// The limit does not matter to replace one
	added(computers(8), "3", "abc", true);

	// Exactly one byte less than the limit, and then the limit
	const std::string block = "computer=Desktop\nkey=abc\n";
	const std::string fits = "#" + std::string(MAX_CONFIG_BYTES - 1 - block.size() - 2, 'x') + "\n";
	CHECK(added(fits, "Desktop", "abc").size() == MAX_CONFIG_BYTES - 1);
	problemOf("x=" + fits, "Desktop", "secret");
	// What may be only a part of the file, even if the result would be shorter
	const std::string start = "computer=Desktop\nkey=" + std::string(128, 'a') + "\n#";
	problemOf(start + std::string(MAX_CONFIG_BYTES - start.size(), 'x'), "Desktop", "secret", true);
}

void testRefused()
{
	problemOf("", "", "secret");
	problemOf("", "   ", "secret");
	problemOf("", "a\nkey=x", "secret");
	problemOf("", std::string(33, 'a'), "secret");
	problemOf("", "Desktop", "");
	problemOf("", "Desktop", "secret key");
	problemOf("", "Desktop", "secret\nserver=1.2.3.4");
	// What is already wrong stays wrong
	problemOf("nonsense\n", "Desktop", "secret");
	problemOf("computer=Laptop\n", "Desktop", "secret");
	problemOf("computer=Desktop\n", "Desktop", "secret", true);
	problemOf("allow_http=yes\n", "Desktop", "secret");
	problemOf("key=a\ncomputer=Laptop\nkey=b\n", "Desktop", "secret");
	// The key of another computer
	problemOf("computer=Laptop\nkey=secret\n", "Desktop", "secret");
	problemOf("computer=Laptop\nkey=secret\ncomputer=Desktop\nkey=old\n", "Desktop", "secret", true);
	problemOf("computer=Desktop\nkey=a\ncomputer=Desktop\nkey=b\n", "Desktop", "secret", false);
}

} // namespace

void testConfigEdit()
{
	testNewFiles();
	testMoreComputers();
	testOldFormat();
	testReplace();
	testLimits();
	testRefused();
}
