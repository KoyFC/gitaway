#include "config.hpp"

namespace {

constexpr uint16_t DEFAULT_PORT = 8420;
constexpr size_t MAX_KEY_LENGTH = 128;

std::string_view trim(std::string_view text)
{
	constexpr std::string_view SPACES = " \t\r";
	const size_t start = text.find_first_not_of(SPACES);
	if (start == std::string_view::npos)
		return {};
	return text.substr(start, text.find_last_not_of(SPACES) - start + 1);
}

// Reads a whole number from 0 to max, without signs or extra zeros
bool parseNumber(std::string_view text, uint32_t max, uint32_t& out)
{
	if (text.empty() || text.size() > 5 || (text.size() > 1 && text[0] == '0'))
		return false;

	out = 0;
	for (const char c : text)
	{
		if (c < '0' || c > '9')
			return false;
		out = out * 10 + static_cast<uint32_t>(c - '0');
	}
	return out <= max;
}

bool parseServer(std::string_view text, Config& out)
{
	uint32_t port = DEFAULT_PORT;
	const size_t colon = text.find(':');
	if (colon != std::string_view::npos)
	{
		if (!parseNumber(text.substr(colon + 1), 65535, port) || port == 0)
			return false;
		text = text.substr(0, colon);
	}

	uint32_t address = 0;
	for (int i = 0; i < 4; i++)
	{
		const size_t dot = i < 3 ? text.find('.') : text.size();
		uint32_t number;
		if (dot == std::string_view::npos || !parseNumber(text.substr(0, dot), 255, number))
			return false;
		address = (address << 8) | number;
		text = i < 3 ? text.substr(dot + 1) : std::string_view();
	}

	out.address = address;
	out.port = static_cast<uint16_t>(port);
	return address != 0;
}

// The key goes in a header, so a line break or a space in it can't be accepted
bool isValidKey(std::string_view key)
{
	if (key.empty() || key.size() > MAX_KEY_LENGTH)
		return false;
	for (const char c : key)
	{
		const bool isLetter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
		if (!isLetter && !(c >= '0' && c <= '9') && c != '-' && c != '_')
			return false;
	}
	return true;
}

// Reserved for private networks, so it can't be a server on the Internet
bool isPrivateAddress(uint32_t address)
{
	return address >> 24 == 10 || address >> 20 == 0xAC1 || address >> 16 == 0xC0A8;
}

} // namespace

bool isTailscaleAddress(uint32_t address)
{
	// 100.64.0.0/10
	return address >> 22 == 0x6440'0000 >> 22;
}

std::string formatAddress(uint32_t address)
{
	std::string text;
	for (int shift = 24; shift >= 0; shift -= 8)
		text += std::to_string((address >> shift) & 0xFF) + (shift > 0 ? "." : "");
	return text;
}

const char* parseConfig(std::string_view text, Config& out)
{
	out = {};
	bool hasServer = false;
	bool hasKey = false;
	bool isHttpAllowed = false;

	// Some Windows editors add this invisible mark at the start
	if (text.starts_with("\xEF\xBB\xBF"))
		text.remove_prefix(3);

	while (!text.empty())
	{
		const size_t lineEnd = text.find('\n');
		const std::string_view line = trim(text.substr(0, lineEnd));
		text = lineEnd == std::string_view::npos ? std::string_view() : text.substr(lineEnd + 1);
		if (line.empty() || line[0] == '#')
			continue;

		const size_t equals = line.find('=');
		if (equals == std::string_view::npos)
			return "Every line must be name=value.";
		const std::string_view name = trim(line.substr(0, equals));
		const std::string_view value = trim(line.substr(equals + 1));

		if (name == "server")
		{
			if (!parseServer(value, out))
				return "\"server\" must be an IPv4 address, with an optional port.";
			hasServer = true;
		}
		else if (name == "key")
		{
			if (!isValidKey(value))
				return "\"key\" is not a valid device key.";
			out.key = value;
			hasKey = true;
		}
		else if (name == "tailscale_key")
		{
			if (!isValidKey(value))
				return "\"tailscale_key\" is not a valid auth key.";
			out.tailscaleKey = value;
		}
		else if (name == "allow_http")
		{
			if (value != "yes" && value != "no")
				return "\"allow_http\" must be yes or no.";
			isHttpAllowed = value == "yes";
		}
	}

	if (!hasServer)
		return "\"server\" is missing.";
	if (!hasKey)
		return "\"key\" is missing.";
	if (!isTailscaleAddress(out.address))
	{
		if (!isPrivateAddress(out.address))
			return "\"server\" must be the Tailscale address of the PC, which starts with 100.";
		if (!isHttpAllowed)
			return "\"server\" is not a Tailscale address, so anyone in the same network could read the key. "
				"Use the Tailscale one, or add allow_http=yes to accept it.";
	}
	return nullptr;
}
