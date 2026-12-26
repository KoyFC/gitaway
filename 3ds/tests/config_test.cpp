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
	return isValid("server=" + server + "\nkey=abc\nallow_http=yes");
}

} // namespace

void testConfig()
{
	Config config;
	CHECK(!parseConfig("server=192.168.1.50:9000\nkey=aZ09-_\nallow_http=yes\n", config));
	CHECK(config.address == 0xC0A80132 && config.port == 9000 && config.key == "aZ09-_");

	// As Notepad could save it, and without a port
	CHECK(!parseConfig("\xEF\xBB\xBF# gitaway\r\n\r\n  server = 100.64.0.1 \r\nkey = abc\t\r\nother = 1", config));
	CHECK(config.address == 0x64400001 && config.port == 8420 && config.key == "abc");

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
}
