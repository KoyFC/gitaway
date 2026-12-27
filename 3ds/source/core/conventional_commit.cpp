#include "conventional_commit.hpp"

#include <algorithm>

namespace {

constexpr std::string_view SPACES = " \t\n\f\r";
// More "fixup!" than anyone writes. Each one takes stack, and the console has little.
constexpr int MAX_SQUASH_WORDS = 16;

bool isSpace(char c)
{
	return SPACES.find(c) != std::string_view::npos;
}

bool isWord(char c)
{
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

char toLower(char c)
{
	return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c;
}

size_t skipSpaces(std::string_view text, size_t pos)
{
	while (pos < text.size() && isSpace(text[pos]))
		pos++;
	return pos;
}

// The position after word and the spaces that have to follow it, or 0
size_t skipWord(std::string_view text, size_t pos, std::string_view word)
{
	if (!text.substr(pos).starts_with(word))
		return 0;
	const size_t end = pos + word.size();
	const size_t next = skipSpaces(text, end);
	return next > end ? next : 0;
}

// True if "!:" or ":" is at pos
bool isColon(std::string_view text, size_t pos)
{
	if (pos < text.size() && text[pos] == '!')
		pos++;
	return pos < text.size() && text[pos] == ':';
}

// "type(scope)!: " starting at pos
std::optional<ConventionalCommit> parseAt(std::string_view title, size_t pos)
{
	pos = skipSpaces(title, pos);
	const size_t start = pos;
	while (pos < title.size() && isWord(title[pos]))
		pos++;
	if (pos == start)
		return std::nullopt;

	ConventionalCommit commit;
	commit.type = title.substr(start, pos - start);
	if (pos < title.size() && title[pos] == '(')
	{
		// The first ")" that is followed by the colon, so it can have others inside
		size_t close = title.find(')', pos + 2);
		while (close != std::string_view::npos && !isColon(title, close + 1))
			close = title.find(')', close + 1);
		if (close == std::string_view::npos)
			return std::nullopt;
		commit.scope = title.substr(pos + 1, close - pos - 1);
		if (commit.scope.find('\n') != std::string_view::npos)
			return std::nullopt;
		pos = close + 1;
	}
	if (!isColon(title, pos))
		return std::nullopt;
	commit.isBreaking = title[pos] == '!';
	pos += commit.isBreaking ? 2 : 1;
	// An address, such as "http://example.com"
	if (title.substr(pos).starts_with("//"))
		return std::nullopt;
	while (pos < title.size() && title[pos] == ' ')
		pos++;
	commit.rest = title.substr(pos);
	return commit;
}

// After "fixup!" and the like, "Merge", "Revert" or "Reapply" can come, or not
std::optional<ConventionalCommit> parseAfterSquash(std::string_view title, size_t start, size_t pos, int words = 0)
{
	if (words > MAX_SQUASH_WORDS)
		return std::nullopt;
	// The same choice is tried first as the pattern of Desktop Plus does
	for (const std::string_view word : {"fixup!", "squash!", "amend!"})
	{
		const size_t next = skipWord(title, pos, word);
		if (next == 0)
			continue;
		if (auto commit = parseAfterSquash(title, start, next, words + 1))
			return commit;
	}

	const auto parseWithPrefix = [&](size_t end) {
		auto commit = parseAt(title, end);
		if (commit)
			commit->prefix = title.substr(start, end - start);
		return commit;
	};
	for (const std::string_view word : {"Merge", "Revert", "Reapply"})
	{
		size_t next = skipWord(title, pos, word);
		if (next == 0)
			continue;
		if (next < title.size() && title[next] == '"')
			next++;
		if (auto commit = parseWithPrefix(next))
			return commit;
	}
	return parseWithPrefix(pos);
}

struct TypeColors
{
	std::string_view type;
	BadgeColors colors;
};

constexpr uint32_t DARK = 0x1F2328;
constexpr uint32_t LIGHT = 0xFFFFFF;

// The ones of Desktop Plus
constexpr TypeColors TYPES[] = {
	{"feat", {0xA2EFDE, DARK}}, {"feature", {0xA2EFDE, DARK}},
	{"fix", {0xCD1831, LIGHT}}, {"fixes", {0xCD1831, LIGHT}}, {"hotfix", {0xCD1831, LIGHT}},
	{"docs", {0x0570BD, LIGHT}}, {"doc", {0x0570BD, LIGHT}}, {"documentation", {0x0570BD, LIGHT}},
	{"build", {0xD04111, LIGHT}}, {"ci", {0xD04111, LIGHT}},
	{"refactor", {0x03717B, LIGHT}},
	{"test", {0x0C7F14, LIGHT}},
	{"release", {0xD4D641, DARK}},
	{"chore", {0xD4D4D4, DARK}}, {"temp", {0xD4D4D4, DARK}}, {"tmp", {0xD4D4D4, DARK}}, {"wip", {0xD4D4D4, DARK}},
	{"revert", {0xF5B1B0, DARK}},
	{"style", {0xD4C5F9, DARK}}, {"spelling", {0xD4C5F9, DARK}},
	{"security", {0xB60205, LIGHT}},
	{"perf", {0xFDD741, DARK}}, {"performance", {0xFDD741, DARK}},
	{"deps", {0xBFD4F2, DARK}}, {"dependency", {0xBFD4F2, DARK}}, {"dependencies", {0xBFD4F2, DARK}},
	{"config", {0xBFD4F2, DARK}}, {"configuration", {0xBFD4F2, DARK}},
	{"infra", {0xFDEDAF, DARK}}, {"infrastructure", {0xFDEDAF, DARK}}, {"ops", {0xFDEDAF, DARK}},
	{"operations", {0xFDEDAF, DARK}},
	{"ui", {0xF1BDDB, DARK}}, {"ux", {0xF1BDDB, DARK}}, {"design", {0xF1BDDB, DARK}},
};

} // namespace

std::optional<ConventionalCommit> parseConventionalCommit(std::string_view title)
{
	const size_t start = skipSpaces(title, 0);
	return parseAfterSquash(title, start, start);
}

std::optional<BadgeColors> getBadgeColors(std::string_view type)
{
	for (const TypeColors& entry : TYPES)
	{
		if (std::equal(type.begin(), type.end(), entry.type.begin(), entry.type.end(),
				[](char a, char b) { return toLower(a) == b; }))
			return entry.colors;
	}
	return std::nullopt;
}
