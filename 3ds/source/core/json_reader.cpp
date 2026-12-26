#include "json_reader.hpp"

#include "utf8.hpp"

namespace {

bool isDigit(char c)
{
	return c >= '0' && c <= '9';
}

} // namespace

bool JsonReader::nextKey(std::string& key)
{
	if (!next('}'))
		return false;

	readString(key);
	skipSpaces();
	if (!consume(':'))
		fail();
	return !failed;
}

void JsonReader::readString(std::string& out)
{
	out.clear();
	skipSpaces();
	if (!consume('"'))
		return fail();

	while (!failed && p < end)
	{
		// Copy everything up to the next special character at once
		const char* start = p;
		while (p < end && *p != '"' && *p != '\\' && static_cast<uint8_t>(*p) >= 0x20)
			p++;
		out.append(start, p);

		if (consume('"'))
			return;
		if (!consume('\\'))
			return fail();
		readEscape(out);
	}
	fail();
}

bool JsonReader::readBool()
{
	skipSpaces();
	if (consumeWord("true"))
		return true;
	if (!consumeWord("false"))
		fail();
	return false;
}

uint32_t JsonReader::readUnsigned()
{
	skipSpaces();
	const char* start = p;
	uint32_t value = 0;
	while (!failed && p < end && isDigit(*p))
	{
		const uint32_t digit = static_cast<uint32_t>(*p - '0');
		if (value > (UINT32_MAX - digit) / 10)
			fail();
		value = value * 10 + digit;
		p++;
	}

	const bool isEmpty = p == start;
	const bool hasExtraZero = p - start > 1 && *start == '0';
	const bool isDecimal = p < end && (*p == '.' || *p == 'e' || *p == 'E');
	if (isEmpty || hasExtraZero || isDecimal)
		fail();
	return failed ? 0 : value;
}

bool JsonReader::readNull()
{
	skipSpaces();
	return consumeWord("null");
}

void JsonReader::skipValue()
{
	skipSpaces();
	if (failed || p == end)
		return fail();

	std::string ignored;
	switch (*p)
	{
	case '{':
		enterObject();
		while (nextKey(ignored))
			skipValue();
		break;
	case '[':
		enterArray();
		while (nextItem())
			skipValue();
		break;
	case '"':
		readString(ignored);
		break;
	case 't':
	case 'f':
		readBool();
		break;
	case 'n':
		if (!readNull())
			fail();
		break;
	default:
		skipNumber();
	}
}

bool JsonReader::finish()
{
	skipSpaces();
	return !failed && depth == 0 && p == end;
}

void JsonReader::enter(char open)
{
	skipSpaces();
	if (depth == MAX_DEPTH || !consume(open))
		return fail();
	isFirst[depth++] = true;
}

bool JsonReader::next(char close)
{
	skipSpaces();
	if (failed || depth == 0)
		return false;
	if (consume(close))
	{
		depth--;
		return false;
	}

	if (!isFirst[depth - 1] && !consume(','))
		fail();
	isFirst[depth - 1] = false;
	return !failed;
}

void JsonReader::skipSpaces()
{
	while (p < end && (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t'))
		p++;
}

bool JsonReader::consume(char expected)
{
	if (failed || p == end || *p != expected)
		return false;
	p++;
	return true;
}

bool JsonReader::consumeWord(std::string_view word)
{
	if (failed || !std::string_view(p, static_cast<size_t>(end - p)).starts_with(word))
		return false;
	p += word.size();
	return true;
}

void JsonReader::skipNumber()
{
	const auto skipDigits = [this] {
		const char* start = p;
		while (p < end && isDigit(*p))
			p++;
		if (p == start)
			fail();
	};

	consume('-');
	if (!consume('0'))
		skipDigits();
	if (consume('.'))
		skipDigits();
	if (consume('e') || consume('E'))
	{
		if (!consume('+'))
			consume('-');
		skipDigits();
	}
}

bool JsonReader::readHex4(uint32_t& out)
{
	if (end - p < 4)
		return false;

	out = 0;
	for (int i = 0; i < 4; i++)
	{
		const char c = *p++;
		uint32_t digit;
		if (isDigit(c))
			digit = static_cast<uint32_t>(c - '0');
		else if (c >= 'a' && c <= 'f')
			digit = static_cast<uint32_t>(c - 'a') + 10;
		else if (c >= 'A' && c <= 'F')
			digit = static_cast<uint32_t>(c - 'A') + 10;
		else
			return false;
		out = out * 16 + digit;
	}
	return true;
}

void JsonReader::readEscape(std::string& out)
{
	if (p == end)
		return fail();

	const char c = *p++;
	switch (c)
	{
	case '"':
	case '\\':
	case '/':
		out += c;
		return;
	case 'b':
		out += '\b';
		return;
	case 'f':
		out += '\f';
		return;
	case 'n':
		out += '\n';
		return;
	case 'r':
		out += '\r';
		return;
	case 't':
		out += '\t';
		return;
	case 'u':
		break;
	default:
		return fail();
	}

	uint32_t character;
	if (!readHex4(character))
		return fail();

	// Emojis and other rare characters come as two escapes in a row
	if (character >= 0xD800 && character <= 0xDBFF)
	{
		const char* afterFirst = p;
		uint32_t second = 0;
		if (consume('\\') && consume('u') && readHex4(second) && second >= 0xDC00 && second <= 0xDFFF)
		{
			character = 0x10000 + ((character - 0xD800) << 10) + (second - 0xDC00);
		}
		else
		{
			p = afterFirst;
			character = REPLACEMENT_CHARACTER;
		}
	}
	else if (character >= 0xDC00 && character <= 0xDFFF)
	{
		character = REPLACEMENT_CHARACTER;
	}
	appendUtf8(out, character);
}
