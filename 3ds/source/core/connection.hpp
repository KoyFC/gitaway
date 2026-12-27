#pragma once

#include <cstdint>
#include <string>
#include <vector>

// The ways of reaching a computer
enum class Route
{
	Tailscale,
	// The local network, with TLS, to where the search found it
	Lan,
	// The local network, unencrypted, to the address in config.txt
	Http,
};

struct Endpoint
{
	// IPv4 address, with the first number in the highest byte
	uint32_t address = 0;
	uint16_t port = 0;

	bool operator==(const Endpoint&) const = default;
};

// One way to one computer
struct Connection
{
	Route route = Route::Http;
	// Only ever sent to this computer
	std::string key;
	// One, except in Lan: all that answered, of which only the computer passes the handshake
	std::vector<Endpoint> endpoints;

	bool operator==(const Connection&) const = default;
};
