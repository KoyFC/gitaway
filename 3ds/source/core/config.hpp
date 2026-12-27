#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// A PC with gitaway, and how to reach it
struct Computer
{
	std::string name;
	// IPv4 address, with the first number in the highest byte
	uint32_t address = 0;
	uint16_t port = 0;
	// Only ever sent to this computer
	std::string key;
};

// If what was loaded from one is also of the other. The name doesn't matter.
bool isSameServer(const Computer& computer, const Computer& other);

struct Config
{
	static constexpr size_t MAX_COMPUTERS = 8;

	// In the order of the file
	std::vector<Computer> computers;
	// To join the Tailscale network the first time. Empty if it is not in the file.
	std::string tailscaleKey;
};

// If not, it is in the local network and nothing encrypts the connection
bool isTailscaleAddress(uint32_t address);
// Reserved for private networks, so it can't be a server on the Internet
bool isPrivateAddress(uint32_t address);
// As in "100.64.0.1"
std::string formatAddress(uint32_t address);

// Reads "name=value" lines. Empty lines and the ones that start with "#" are ignored.
// Each "computer=" line starts the block of one computer. A file without them has
// only one, named "PC".
// Returns what is wrong, if anything, and then out is not usable. It never includes
// the values, because it is shown on screen.
std::optional<std::string> parseConfig(std::string_view text, Config& out);
