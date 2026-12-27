#include "config.hpp"

#include "utf8.hpp"

namespace {

constexpr uint16_t DEFAULT_PORT = 8420;
constexpr size_t MAX_KEY_LENGTH = 128;
constexpr size_t MAX_NAME_CHARACTERS = 32;
constexpr char DEFAULT_NAME[] = "PC";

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

bool parseServer(std::string_view text, Computer& out)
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

// It is shown on screen, so it has to be text that can be drawn
bool isValidName(std::string_view name)
{
	const char* p = name.data();
	const char* end = p + name.size();
	size_t characters = 0;
	while (p < end)
	{
		const char* start = p;
		const uint32_t character = decodeUtf8(p, end);
		// Invalid bytes are read as this one, which can also be written
		if (character == REPLACEMENT_CHARACTER && std::string_view(start, static_cast<size_t>(p - start)) != "\xEF\xBF\xBD")
			return false;
		if (character < 0x20 || (character >= 0x7F && character < 0xA0))
			return false;
		characters++;
	}
	return characters > 0 && characters <= MAX_NAME_CHARACTERS;
}

// The lines of one computer
struct Block
{
	Computer computer;
	bool hasServer = false;
	bool hasKey = false;
	bool hasAllowHttp = false;
	bool isHttpAllowed = false;
};

// What is wrong with a computer once all its lines have been read
const char* checkBlock(const Block& block)
{
	if (!block.hasServer)
		return "\"server\" is missing.";
	if (!block.hasKey)
		return "\"key\" is missing.";
	if (!isTailscaleAddress(block.computer.address))
	{
		if (!isPrivateAddress(block.computer.address))
			return "\"server\" must be the Tailscale address of the PC, which starts with 100.";
		if (!block.isHttpAllowed)
			return "\"server\" is not a Tailscale address, so anyone in the same network could read the key. "
				"Use the Tailscale one, or add allow_http=yes to accept it.";
	}
	return nullptr;
}

// number is the position of the block in the file, from 1, or 0 if there are none
std::string describeProblem(size_t number, const std::string& problem)
{
	return number == 0 ? problem : "Computer " + std::to_string(number) + ": " + problem;
}

// Checks the last block and adds its computer
std::optional<std::string> addComputer(const Block& block, size_t number, Config& out)
{
	if (const char* problem = checkBlock(block))
		return describeProblem(number, problem);
	for (size_t i = 0; i < out.computers.size(); i++)
	{
		const std::string other = std::to_string(i + 1) + ".";
		if (out.computers[i].name == block.computer.name)
			return describeProblem(number, "it has the same name as computer " + other);
		// One of them would receive the key of the other
		if (out.computers[i].key == block.computer.key)
			return describeProblem(number, "it has the same key as computer " + other);
	}
	out.computers.push_back(block.computer);
	return std::nullopt;
}

} // namespace

bool isTailscaleAddress(uint32_t address)
{
	// 100.64.0.0/10
	return address >> 22 == 0x6440'0000 >> 22;
}

bool isSameServer(const Computer& computer, const Computer& other)
{
	return computer.address == other.address && computer.port == other.port && computer.key == other.key;
}

std::string formatAddress(uint32_t address)
{
	std::string text;
	for (int shift = 24; shift >= 0; shift -= 8)
		text += std::to_string((address >> shift) & 0xFF) + (shift > 0 ? "." : "");
	return text;
}

std::optional<std::string> parseConfig(std::string_view text, Config& out)
{
	out = {};
	// Some Windows editors add this invisible mark at the start
	if (text.starts_with("\xEF\xBB\xBF"))
		text.remove_prefix(3);

	Block block;
	// 0 until the first "computer=" line
	size_t number = 0;
	// The lines of a computer that are before the first block
	bool hasLooseLines = false;

	while (!text.empty())
	{
		const size_t lineEnd = text.find('\n');
		const std::string_view line = trim(text.substr(0, lineEnd));
		text = lineEnd == std::string_view::npos ? std::string_view() : text.substr(lineEnd + 1);
		if (line.empty() || line[0] == '#')
			continue;

		const size_t equals = line.find('=');
		if (equals == std::string_view::npos)
			return describeProblem(number, "Every line must be name=value.");
		const std::string_view name = trim(line.substr(0, equals));
		const std::string_view value = trim(line.substr(equals + 1));

		if (name == "computer")
		{
			if (number == 0 && hasLooseLines)
				return "With \"computer\" lines, \"server\", \"key\" and \"allow_http\" go below one of them.";
			if (number > 0)
				if (std::optional<std::string> problem = addComputer(block, number, out))
					return problem;
			if (number == Config::MAX_COMPUTERS)
				return "There can be up to 8 computers.";
			block = {};
			number++;
			if (!isValidName(value))
				return describeProblem(number, "the name must have 1 to 32 characters, without control characters.");
			block.computer.name = value;
			continue;
		}

		// In a block, a second line of one is more likely a missing "computer" line
		const bool isRepeated = (name == "server" && block.hasServer) || (name == "key" && block.hasKey)
			|| (name == "allow_http" && block.hasAllowHttp);
		if (number > 0 && isRepeated)
			return describeProblem(number, "\"" + std::string(name) + "\" is twice. Is a \"computer\" line missing?");

		if (name == "server")
		{
			if (!parseServer(value, block.computer))
				return describeProblem(number, "\"server\" must be an IPv4 address, with an optional port.");
			block.hasServer = true;
		}
		else if (name == "key")
		{
			if (!isValidKey(value))
				return describeProblem(number, "\"key\" is not a valid device key.");
			block.computer.key = value;
			block.hasKey = true;
		}
		else if (name == "tailscale_key")
		{
			if (!isValidKey(value))
				return describeProblem(number, "\"tailscale_key\" is not a valid auth key.");
			out.tailscaleKey = value;
			continue;
		}
		else if (name == "allow_http")
		{
			if (value != "yes" && value != "no")
				return describeProblem(number, "\"allow_http\" must be yes or no.");
			block.hasAllowHttp = true;
			block.isHttpAllowed = value == "yes";
		}
		else
			continue;
		hasLooseLines = hasLooseLines || number == 0;
	}

	if (number == 0)
		block.computer.name = DEFAULT_NAME;
	return addComputer(block, number, out);
}
