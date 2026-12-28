#include "config_edit.hpp"

#include "config.hpp"

#include <algorithm>
#include <utility>

namespace {

constexpr std::string_view BOM = "\xEF\xBB\xBF";
// The name of the only computer of a file without "computer" lines
constexpr std::string_view DEFAULT_NAME = "PC";
constexpr std::string_view SPACES = " \t\r";

// The same reading of lines as in parseConfig
std::string_view trim(std::string_view text)
{
	const size_t start = text.find_first_not_of(SPACES);
	if (start == std::string_view::npos)
		return {};
	return text.substr(start, text.find_last_not_of(SPACES) - start + 1);
}

// Where the value of a key line is in the text
struct Span
{
	size_t start = std::string_view::npos;
	size_t size = 0;
};

struct Scan
{
	bool hasComputers = false;
	// Of the first "server", "key" or "allow_http" line that is before any "computer" one
	size_t looseStart = std::string_view::npos;
	// If there is a computer with the name, and the value of its "key" line
	bool hasName = false;
	Span key;
};

Scan scan(std::string_view text, std::string_view name)
{
	Scan result;
	// Of the key of a file without "computer" lines
	Span looseKey;
	bool isInNamed = false;
	size_t start = text.starts_with(BOM) ? BOM.size() : 0;
	while (start < text.size())
	{
		const size_t end = std::min(text.find('\n', start), text.size());
		const std::string_view line = trim(text.substr(start, end - start));
		const size_t lineStart = start;
		start = end + 1;
		const size_t equals = line.find('=');
		if (line.empty() || line[0] == '#' || equals == std::string_view::npos)
			continue;

		const std::string_view field = trim(line.substr(0, equals));
		const std::string_view value = trim(line.substr(equals + 1));
		if (field == "computer")
		{
			result.hasComputers = true;
			isInNamed = value == name && !result.hasName;
			result.hasName = result.hasName || isInNamed;
			continue;
		}
		if (field != "server" && field != "key" && field != "allow_http")
			continue;
		if (!result.hasComputers && result.looseStart == std::string_view::npos)
			result.looseStart = lineStart;
		if (field != "key")
			continue;

		// Only the value is replaced, so what is around it stays
		const size_t offset = static_cast<size_t>(line.data() - text.data());
		const Span span = {value.empty() ? offset + equals + 1 : static_cast<size_t>(value.data() - text.data()),
			value.size()};
		if (isInNamed)
			result.key = span;
		else if (!result.hasComputers)
			looseKey = span;
	}

	if (!result.hasComputers && result.looseStart != std::string_view::npos && name == DEFAULT_NAME)
	{
		result.hasName = true;
		result.key = looseKey;
	}
	return result;
}

ConfigEdit fail(std::string problem)
{
	return {ConfigEdit::Status::Failed, "", std::move(problem)};
}

// The result of an edit, if the app can read it
ConfigEdit check(std::string text)
{
	if (text.size() >= MAX_CONFIG_BYTES)
		return fail("config.txt would be too long.");
	Config config;
	if (std::optional<std::string> problem = parseConfig(text, config))
		return fail(std::move(*problem));
	return {ConfigEdit::Status::Added, std::move(text), ""};
}

} // namespace

ConfigEdit addComputer(std::string_view text, std::string_view name, std::string_view key, bool canReplace)
{
	// As it will be read
	name = trim(name);
	if (!isValidName(name))
		return fail("The name of the PC can't be used.");
	if (!isValidKey(key))
		return fail("The key is not valid.");
	// A caller that reads up to the limit may have only a part of it, which must not be saved
	if (text.size() >= MAX_CONFIG_BYTES)
		return fail("config.txt is too long.");

	const Scan found = scan(text, name);
	std::string result(text);
	if (found.hasName)
	{
		if (found.key.start == std::string_view::npos)
			return fail("The computer with that name has no \"key\" line.");
		result.replace(found.key.start, found.key.size, key);
		ConfigEdit edit = check(std::move(result));
		if (edit.status == ConfigEdit::Status::Added && !canReplace)
			return {ConfigEdit::Status::NeedsReplace, "", ""};
		return edit;
	}

	const std::string end = text.find("\r\n") != std::string_view::npos ? "\r\n" : "\n";
	// The one that there is gets a name, so that there can be another one
	if (!found.hasComputers && found.looseStart != std::string_view::npos)
		result.insert(found.looseStart, "computer=" + std::string(DEFAULT_NAME) + end);
	if (!result.empty() && result != BOM && result.back() != '\n')
		result += end;
	result += "computer=";
	result += name;
	result += end;
	result += "key=";
	result += key;
	result += end;
	return check(std::move(result));
}
