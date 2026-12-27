#include "message_layout.hpp"

#include "utf8.hpp"

#include <algorithm>

namespace {

// Git drops the empty lines at both ends
std::string_view trimMessage(std::string_view message)
{
	const size_t first = message.find_first_not_of(" \n");
	if (first == std::string_view::npos)
		return {};
	const size_t lineStart = message.rfind('\n', first);
	message.remove_prefix(lineStart == std::string_view::npos ? 0 : lineStart + 1);
	return message.substr(0, message.find_last_not_of(" \n") + 1);
}

// Adds the lines that one line of the message needs. An empty one stays empty.
// The first of them is narrower by indent.
void wrapLine(std::string_view line, bool isTitle, float maxWidth, float indent, bool isSmall,
	const MeasureText& measure, std::vector<MessageLine>& out)
{
	do
	{
		const char* p = line.data();
		const char* end = p + line.size();
		size_t size = 0;
		while (p < end)
		{
			// Whole characters only, so that none is cut in half
			decodeUtf8(p, end);
			const size_t next = static_cast<size_t>(p - line.data());
			// At least one, so that it always moves forward
			if (size > 0 && measure(line.substr(0, next), isSmall) > maxWidth - indent)
				break;
			size = next;
		}
		if (size < line.size())
		{
			// Split after a space or a "/", if there is one
			const size_t split = line.substr(0, size).find_last_of(" /");
			if (split != std::string_view::npos)
				size = split + 1;
		}
		out.push_back({std::string(line.substr(0, size)), isTitle});
		line.remove_prefix(size);
		indent = 0.0f;
	} while (!line.empty());
}

std::vector<MessageLine> wrapMessage(std::string_view message, float maxWidth, bool isSmall, const MeasureText& measure,
	const TitleIndent& indent)
{
	std::vector<MessageLine> lines;
	bool isTitle = true;
	while (!message.empty())
	{
		const size_t end = message.find('\n');
		std::string_view line = message.substr(0, end);
		float width = 0.0f;
		if (isTitle)
		{
			// The spaces at the end of a title of only a prefix are trimmed
			line.remove_prefix(std::min(indent.skip, line.size()));
			width = isSmall ? indent.smallWidth : indent.width;
		}
		wrapLine(line, isTitle, maxWidth, width, isSmall, measure, lines);
		message.remove_prefix(end == std::string_view::npos ? message.size() : end + 1);
		isTitle = false;
	}
	return lines;
}

} // namespace

std::string_view getMessageTitle(std::string_view message)
{
	message = trimMessage(message);
	return message.substr(0, message.find('\n'));
}

MessageLayout layoutMessage(std::string_view message, float maxWidth, size_t maxLines, size_t maxSmallLines,
	const MeasureText& measure, const TitleIndent& indent)
{
	message = trimMessage(message);
	if (message.empty())
		return {};

	MessageLayout layout = {wrapMessage(message, maxWidth, false, measure, indent), false, false};
	if (layout.lines.size() <= maxLines)
		return layout;
	layout = {wrapMessage(message, maxWidth, true, measure, indent), true, false};
	if (layout.lines.size() <= maxSmallLines)
		return layout;
	layout.lines.resize(maxSmallLines - 1);
	layout.isCut = true;
	return layout;
}
