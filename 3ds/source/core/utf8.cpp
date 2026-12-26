#include "utf8.hpp"

uint32_t decodeUtf8(const char*& p, const char* end)
{
	const uint8_t first = static_cast<uint8_t>(*p++);
	if (first < 0x80)
		return first;

	int extraBytes;
	uint32_t character;
	uint32_t minimum;
	if ((first & 0xE0) == 0xC0)
	{
		extraBytes = 1;
		character = first & 0x1F;
		minimum = 0x80;
	}
	else if ((first & 0xF0) == 0xE0)
	{
		extraBytes = 2;
		character = first & 0x0F;
		minimum = 0x800;
	}
	else if ((first & 0xF8) == 0xF0)
	{
		extraBytes = 3;
		character = first & 0x07;
		minimum = 0x10000;
	}
	else
	{
		return REPLACEMENT_CHARACTER;
	}

	if (end - p < extraBytes)
		return REPLACEMENT_CHARACTER;
	for (int i = 0; i < extraBytes; i++)
	{
		const uint8_t byte = static_cast<uint8_t>(p[i]);
		if ((byte & 0xC0) != 0x80)
			return REPLACEMENT_CHARACTER;
		character = (character << 6) | (byte & 0x3F);
	}

	const bool isSurrogate = character >= 0xD800 && character <= 0xDFFF;
	if (character < minimum || character > 0x10FFFF || isSurrogate)
		return REPLACEMENT_CHARACTER;

	p += extraBytes;
	return character;
}

void appendUtf8(std::string& out, uint32_t character)
{
	if (character < 0x80)
	{
		out += static_cast<char>(character);
	}
	else if (character < 0x800)
	{
		out += static_cast<char>(0xC0 | (character >> 6));
		out += static_cast<char>(0x80 | (character & 0x3F));
	}
	else if (character < 0x10000)
	{
		out += static_cast<char>(0xE0 | (character >> 12));
		out += static_cast<char>(0x80 | ((character >> 6) & 0x3F));
		out += static_cast<char>(0x80 | (character & 0x3F));
	}
	else
	{
		out += static_cast<char>(0xF0 | (character >> 18));
		out += static_cast<char>(0x80 | ((character >> 12) & 0x3F));
		out += static_cast<char>(0x80 | ((character >> 6) & 0x3F));
		out += static_cast<char>(0x80 | (character & 0x3F));
	}
}
