#pragma once

#include <cstdint>
#include <string>
#include <string_view>

struct Config
{
	// IPv4 address, with the first number in the highest byte
	uint32_t address = 0;
	uint16_t port = 0;
	std::string key;
	// To join the Tailscale network the first time. Empty if it is not in the file.
	std::string tailscaleKey;
};

// If not, it is in the local network and nothing encrypts the connection
bool isTailscaleAddress(uint32_t address);
// As in "100.64.0.1"
std::string formatAddress(uint32_t address);

// Reads "name=value" lines. Empty lines and the ones that start with "#" are ignored.
// Returns null, or what is wrong. It never includes the values, because it is
// shown on screen.
const char* parseConfig(std::string_view text, Config& out);
