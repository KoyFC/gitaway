#include "check.hpp"
#include "config.hpp"

namespace {

bool isValid(std::string_view text)
{
	Config config;
	return parseConfig(text, config) == nullptr;
}

bool isValidServer(const std::string& server)
{
	return isValid("server=" + server + "\nkey=abc");
}

} // namespace

void testConfig()
{
	Config config;
	CHECK(!parseConfig("server=192.168.1.50:9000\nkey=aZ09-_\n", config));
	CHECK(config.address == 0xC0A80132 && config.port == 9000 && config.key == "aZ09-_");

	// As Notepad could save it, and without a port
	CHECK(!parseConfig("\xEF\xBB\xBF# gitaway\r\n\r\n  server = 10.0.0.1 \r\nkey = abc\t\r\nother = 1", config));
	CHECK(config.address == 0x0A000001 && config.port == 8420 && config.key == "abc");

	CHECK(isValidServer("0.0.0.1"));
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
	CHECK(!isValid("server=10.0.0.1"));
	CHECK(!isValid("key=abc"));
	CHECK(!isValid("server=10.0.0.1\nkey="));
	CHECK(!isValid("server=10.0.0.1\nkey=a b"));
	CHECK(!isValid("server=10.0.0.1\nkey=a\rX-Other: b"));
	CHECK(!isValid("server=10.0.0.1\nkey=" + std::string(129, 'a')));
	CHECK(!isValid("server=10.0.0.1\nkey=abc\nnot a setting"));
}
