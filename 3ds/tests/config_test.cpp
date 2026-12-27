#include "check.hpp"
#include "config.hpp"

#include <string>

namespace {

bool isValid(std::string_view text)
{
	Config config;
	return !parseConfig(text, config);
}

std::string getProblem(std::string_view text)
{
	Config config;
	return parseConfig(text, config).value_or("");
}

bool isValidServer(const std::string& server)
{
	return isValid("server=" + server + "\nkey=abc\nallow_http=yes");
}

std::string makeBlock(const std::string& name, const std::string& key)
{
	return "computer=" + name + "\nkey=" + key + "\nserver=100.64.0.1\n";
}

void testComputers()
{
	Config config;
	CHECK(!parseConfig("tailscale_key=tskey-a\ncomputer = Desktop \nkey=abc\nserver=100.64.0.1\n\n# home\n"
		"computer=Port\xC3\xA1til\nserver=192.168.1.2:9000\nallow_http=yes\nkey=def\n", config));
	CHECK(config.tailscaleKey == "tskey-a");
	CHECK(config.computers.size() == 2);
	CHECK(config.computers[0].name == "Desktop" && config.computers[0].key == "abc");
	CHECK(config.computers[0].address == 0x64400001 && config.computers[0].port == 8420);
	CHECK(config.computers[1].name == "Port\xC3\xA1til" && config.computers[1].key == "def");
	CHECK(config.computers[1].address == 0xC0A80102 && config.computers[1].port == 9000);

	std::string eight;
	for (int i = 1; i <= 8; i++)
		eight += makeBlock("pc" + std::to_string(i), "key" + std::to_string(i));
	CHECK(isValid(eight));
	CHECK(getProblem(eight + makeBlock("pc9", "key9")) == "There can be up to 8 computers.");

	// Repeated names and keys, without showing them
	const std::string first = makeBlock("Alpha", "secretOne");
	CHECK(getProblem(first + makeBlock("Alpha", "secretTwo")) == "Computer 2: it has the same name as computer 1.");
	CHECK(getProblem(first + makeBlock("Beta", "secretOne")) == "Computer 2: it has the same key as computer 1.");

	// Each computer needs its own lines: allow_http included
	CHECK(getProblem(first + "computer=Beta\nserver=100.64.0.2\n") == "Computer 2: \"key\" is missing.");
	// With "computer" lines, one without "server" is only for the local network
	CHECK(!parseConfig(first + "computer=Beta\nkey=def\n", config));
	CHECK(config.computers.size() == 2 && config.computers[1].address == 0 && config.computers[1].port == 0);
	CHECK(getProblem("key=def\n") == "\"server\" is missing.");
	CHECK(getProblem("computer=Beta\n") == "Computer 1: \"key\" is missing.");
	CHECK(getProblem("computer=Beta\nkey=def\nserver=0.0.0.0\n").starts_with("Computer 1: \"server\" must be"));
	CHECK(!isValid("computer=Alpha\nkey=a\nserver=10.0.0.1\ncomputer=Beta\nkey=b\nserver=10.0.0.2\nallow_http=yes"));
	CHECK(!isValid("computer=Alpha\nkey=a\nserver=10.0.0.1\nallow_http=yes\ncomputer=Beta\nkey=b\nserver=10.0.0.2"));

	// With blocks, nothing of a computer can be outside them
	for (const char* line : {"key=abc", "server=100.64.0.9", "allow_http=yes"})
		CHECK(!isValid(std::string(line) + "\n" + first));
	CHECK(isValid("other=1\ntailscale_key=a\n" + first + "tailscale_key=b\n"));
	// A forgotten "computer" line would mix two computers
	for (const char* line : {"key=def", "server=100.64.0.9"})
		CHECK(!isValid(first + line));
	CHECK(!isValid(first + "allow_http=no\nallow_http=no"));

	// Names
	const auto hasName = [](const std::string& name) { return isValid(makeBlock(name, "abc")); };
	CHECK(hasName("a"));
	CHECK(hasName(std::string(32, 'a')));
	CHECK(!hasName(std::string(33, 'a')));
	CHECK(!hasName(""));
	CHECK(!hasName("a\tb"));
	CHECK(!hasName("a\x1B" "b"));
	CHECK(!hasName("a\x7F"));
	// U+0085, a control character of two bytes
	CHECK(!hasName("a\xC2\x85"));
	// Not UTF-8
	CHECK(!hasName("a\xF3"));
	CHECK(hasName("\xEF\xBF\xBD"));
	// 32 characters of 4 bytes
	std::string wide;
	for (int i = 0; i < 32; i++)
		wide += "\xF0\x9F\x92\xBB";
	CHECK(hasName(wide));

	// Errors say which block, and no value
	const std::string bad = first + "computer=Beta\nkey=secret two\nserver=100.64.0.2";
	CHECK(getProblem(bad) == "Computer 2: \"key\" is not a valid device key.");
	CHECK(getProblem("computer=Alpha\nkey=a\nserver=8.8.8.8").find("8.8") == std::string::npos);
	CHECK(getProblem(first + "nonsense").starts_with("Computer 1: "));
}

} // namespace

void testConfig()
{
	Config config;
	CHECK(!parseConfig("server=192.168.1.50:9000\nkey=aZ09-_\nallow_http=yes\n", config));
	CHECK(config.computers.size() == 1 && config.computers[0].name == "PC");
	CHECK(config.computers[0].address == 0xC0A80132 && config.computers[0].port == 9000);
	CHECK(config.computers[0].key == "aZ09-_");

	// As Notepad could save it, and without a port
	CHECK(!parseConfig("\xEF\xBB\xBF# gitaway\r\n\r\n  server = 100.64.0.1 \r\nkey = abc\t\r\nother = 1", config));
	CHECK(config.computers[0].address == 0x64400001 && config.computers[0].port == 8420);
	CHECK(config.computers[0].key == "abc");

	CHECK(config.tailscaleKey.empty());
	CHECK(!parseConfig("server=100.64.0.1\nkey=abc\ntailscale_key=tskey-auth-a1-B2", config));
	CHECK(config.tailscaleKey == "tskey-auth-a1-B2");
	CHECK(!isValid("server=100.64.0.1\nkey=abc\ntailscale_key=a b"));

	// Without encryption, only to private addresses and if the user accepts it
	for (const char* address : {"10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1"})
	{
		CHECK(isValidServer(address));
		CHECK(!isValid(std::string("key=abc\nserver=") + address));
		CHECK(!isValid(std::string("key=abc\nallow_http=no\nserver=") + address));
		CHECK(!isValid(std::string("key=abc\nallow_http=true\nserver=") + address));
	}
	for (const char* address : {"100.64.0.0", "100.127.255.255"})
		CHECK(isValid(std::string("key=abc\nserver=") + address));
	for (const char* address : {"8.8.8.8", "100.63.255.255", "100.128.0.0", "172.15.0.1", "172.32.0.1", "192.169.0.1",
			"127.0.0.1", "0.0.0.1", "255.255.255.255"})
		CHECK(!isValidServer(address));

	CHECK(!isValidServer(""));
	CHECK(!isValidServer("my-pc"));
	CHECK(!isValidServer("http://10.0.0.1"));
	CHECK(!isValidServer("10.0.0"));
	CHECK(!isValidServer("10.0.0.1.2"));
	CHECK(!isValidServer("10.0.0.256"));
	CHECK(!isValidServer("10.0.0.01"));
	CHECK(!isValidServer("10..0.1"));
	CHECK(!isValidServer("0.0.0.0"));
	CHECK(!isValidServer("10.0.0.1:"));
	CHECK(!isValidServer("10.0.0.1:0"));
	CHECK(!isValidServer("10.0.0.1:65536"));
	CHECK(!isValidServer("10.0.0.1:80:80"));

	CHECK(!isValid(""));
	CHECK(!isValid("server=100.64.0.1"));
	CHECK(!isValid("key=abc"));
	CHECK(!isValid("server=100.64.0.1\nkey="));
	CHECK(!isValid("server=100.64.0.1\nkey=a b"));
	CHECK(!isValid("server=100.64.0.1\nkey=a\rX-Other: b"));
	CHECK(!isValid("server=100.64.0.1\nkey=" + std::string(129, 'a')));
	CHECK(!isValid("server=100.64.0.1\nkey=abc\nnot a setting"));

	// As before, the last line of each name is the one that counts
	CHECK(!parseConfig("server=100.64.0.1\nkey=abc\nkey=def", config));
	CHECK(config.computers[0].key == "def");

	testComputers();
}
