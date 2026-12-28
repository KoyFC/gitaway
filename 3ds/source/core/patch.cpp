#include "patch.hpp"

#include "http_request.hpp"
#include "utf8.hpp"

#include <algorithm>

namespace {

constexpr int TAB_WIDTH = 4;
// A line can be as long as a whole response, and its size has 24 bits
static_assert(HttpRequest::MAX_BODY_BYTES < 1 << 24);

// It only looks at the first character: "+++" is an added line that starts
// with "++", because the server removes the file headers.
PatchLineType getLineType(std::string_view line)
{
	switch (line.empty() ? ' ' : line[0])
	{
	case '+':
		return PatchLineType::Added;
	case '-':
		return PatchLineType::Removed;
	case '@':
		return PatchLineType::Hunk;
	case '\\':
		return PatchLineType::Note;
	default:
		return PatchLineType::Context;
	}
}

// Not the empty ones, nor what is not from either file
bool isCode(std::string_view line)
{
	return !line.empty() && (line[0] == ' ' || line[0] == '+' || line[0] == '-');
}

SyntaxState scanState(std::string_view line, Language language, SyntaxState state)
{
	return SyntaxScanner(line, 1, language, state).finish();
}

// Accents that are written after their letter, and emoji variations
bool isCombining(uint32_t character)
{
	return (character >= 0x0300 && character <= 0x036F) || (character >= 0xFE00 && character <= 0xFE0F);
}

// Characters that could hide something, or make the code look different from what it is
bool isInvisible(uint32_t character)
{
	return (character >= 0x80 && character < 0xA0) || (character >= 0x200B && character <= 0x200F)
		|| (character >= 0x2028 && character <= 0x202E) || (character >= 0x2060 && character <= 0x206F)
		|| character == 0xFEFF;
}

// Asian characters and emojis need two columns
bool isWide(uint32_t character)
{
	return (character >= 0x1100 && character <= 0x115F) || (character >= 0x2E80 && character <= 0xA4CF)
		|| (character >= 0xAC00 && character <= 0xD7A3) || (character >= 0xF900 && character <= 0xFAFF)
		|| (character >= 0xFF00 && character <= 0xFF60) || (character >= 0xFFE0 && character <= 0xFFE6)
		|| (character >= 0x1F300 && character <= 0x1FAFF) || (character >= 0x20000 && character <= 0x3FFFD);
}

} // namespace

bool CellReader::next(Cell& cell)
{
	if (pending != 0)
	{
		cell = {pending, column++, 1, static_cast<uint32_t>(p - begin - 1)};
		pending = 0;
		return true;
	}

	while (p < end)
	{
		const auto offset = static_cast<uint32_t>(p - begin);
		uint32_t character = decodeUtf8(p, end);
		if (character == '\t')
		{
			// The first column is the "+", "-" or space of the diff, not part of the code
			column += TAB_WIDTH - (column + TAB_WIDTH - 1) % TAB_WIDTH;
			continue;
		}
		if (isCombining(character))
			continue;

		if (character < 0x20 || character == 0x7F)
		{
			pending = character ^ 0x40;
			character = '^';
		}
		else if (isInvisible(character))
		{
			character = REPLACEMENT_CHARACTER;
		}
		const int width = isWide(character) ? 2 : 1;
		cell = {character, column, width, offset};
		column += width;
		return true;
	}
	return false;
}

void Patch::set(std::string newText, Language newLanguage)
{
	text = std::move(newText);
	language = newLanguage;
	lines.clear();
	columnCount = 0;
	lines.reserve(static_cast<size_t>(std::count(text.begin(), text.end(), '\n')) + 1);

	// The old and the new file can be inside different strings or comments
	SyntaxState oldState = SyntaxState::Normal;
	SyntaxState newState = SyntaxState::Normal;
	size_t start = 0;
	while (start < text.size())
	{
		size_t end = text.find('\n', start);
		if (end == std::string::npos)
			end = text.size();

		std::string_view line = std::string_view(text).substr(start, end - start);
		const PatchLineType type = getLineType(line);
		// In added and removed lines it stays, because it can be the only change
		if (type != PatchLineType::Added && type != PatchLineType::Removed && line.ends_with('\r'))
			line.remove_suffix(1);
		SyntaxState state = SyntaxState::Normal;
		if (type == PatchLineType::Hunk)
		{
			// The lines before it are not here
			oldState = newState = SyntaxState::Normal;
		}
		else if (type != PatchLineType::Note)
		{
			state = type == PatchLineType::Removed ? oldState : newState;
			if (language != Language::None && isCode(line))
			{
				const SyntaxState next = scanState(line, language, state);
				if (type == PatchLineType::Context)
					oldState = oldState == newState ? next : scanState(line, language, oldState);
				(type == PatchLineType::Removed ? oldState : newState) = next;
			}
		}
		lines.push_back(Line{static_cast<uint32_t>(start), static_cast<uint32_t>(line.size()) & 0xFFFFFF, type, state});

		CellReader reader(line);
		Cell cell;
		while (reader.next(cell))
			;
		columnCount = std::max(columnCount, reader.getColumn());

		start = end + 1;
	}
}

bool Patch::isHighlighted(int index) const
{
	// Hunks and notes start with other characters
	return language != Language::None && isCode(getLine(index));
}

std::string_view Patch::getLine(int index) const
{
	const Line& line = lines[static_cast<size_t>(index)];
	return std::string_view(text).substr(line.start, line.size);
}
