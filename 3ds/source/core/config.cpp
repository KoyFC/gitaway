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

} // namespace

const char* parseConfig(std::string_view text, Config& out)
{
	out = {};
	bool hasServer = false;
	bool hasKey = false;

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
	}

	if (!hasServer)
		return "\"server\" is missing.";
	if (!hasKey)
		return "\"key\" is missing.";
	return nullptr;
}
