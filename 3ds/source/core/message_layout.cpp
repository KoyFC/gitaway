#include "message_layout.hpp"

#include "utf8.hpp"

namespace {

// Adds the lines that one line of the message needs. An empty one stays empty.
void wrapLine(std::string_view line, bool isTitle, float maxWidth, bool isSmall, const MeasureText& measure,
	std::vector<MessageLine>& out)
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
			if (size > 0 && measure(line.substr(0, next), isSmall) > maxWidth)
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
	} while (!line.empty());
}

std::vector<MessageLine> wrapMessage(std::string_view message, float maxWidth, bool isSmall, const MeasureText& measure)
{
	std::vector<MessageLine> lines;
	bool isTitle = true;
	while (!message.empty())
	{
		const size_t end = message.find('\n');
		wrapLine(message.substr(0, end), isTitle, maxWidth, isSmall, measure, lines);
		message.remove_prefix(end == std::string_view::npos ? message.size() : end + 1);
		isTitle = false;
	}
	return lines;
}

} // namespace

MessageLayout layoutMessage(std::string_view message, float maxWidth, size_t maxLines, size_t maxSmallLines,
	const MeasureText& measure)
{
	// Git drops the empty lines at both ends
	const size_t first = message.find_first_not_of(" \n");
	if (first == std::string_view::npos)
		return {};
	const size_t lineStart = message.rfind('\n', first);
	message.remove_prefix(lineStart == std::string_view::npos ? 0 : lineStart + 1);
	message = message.substr(0, message.find_last_not_of(" \n") + 1);

	MessageLayout layout = {wrapMessage(message, maxWidth, false, measure), false, false};
	if (layout.lines.size() <= maxLines)
		return layout;
	layout = {wrapMessage(message, maxWidth, true, measure), true, false};
	if (layout.lines.size() <= maxSmallLines)
		return layout;
	layout.lines.resize(maxSmallLines - 1);
	layout.isCut = true;
	return layout;
}
