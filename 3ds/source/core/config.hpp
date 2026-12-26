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
};

// Reads "name=value" lines. Empty lines and the ones that start with "#" are ignored.
// Returns null, or what is wrong. It never includes the values, because it is
// shown on screen.
const char* parseConfig(std::string_view text, Config& out);
