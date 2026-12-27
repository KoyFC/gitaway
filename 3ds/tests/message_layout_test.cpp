#include "check.hpp"
#include "message_layout.hpp"
#include "utf8.hpp"

namespace {

// 10 pixels for each character, and 8 in the small size
float measure(std::string_view text, bool isSmall)
{
	const char* p = text.data();
	const char* end = p + text.size();
	float width = 0.0f;
	while (p < end)
	{
		decodeUtf8(p, end);
		width += isSmall ? 8.0f : 10.0f;
	}
	return width;
}

std::string join(const MessageLayout& layout)
{
	std::string result;
	for (const MessageLine& line : layout.lines)
		result += (line.isTitle ? "*" : "") + line.text + "|";
	return result;
}

MessageLayout layout(std::string_view message, size_t maxLines = 10, size_t maxSmallLines = 12)
{
	return layoutMessage(message, 100.0f, maxLines, maxSmallLines, measure);
}

} // namespace

void testMessageLayout()
{
	CHECK(join(layout("Title")) == "*Title|");
	CHECK(join(layout("\n  \nTitle\n\nbody\n\n\nmore\n\n")) == "*Title||body|||more|");
	CHECK(join(layout("  indented")) == "*  indented|");
	CHECK(layout("").lines.empty() && layout(" \n \n").lines.empty());

	// Wrapped after a space or a "/", or between characters
	CHECK(join(layout("one two three\nsrc/core/file")) == "*one two |*three|src/core/|file|");
	CHECK(join(layout("abcdefghijklm")) == "*abcdefghij|*klm|");

	// Never half a character
	std::string euros;
	for (int i = 0; i < 25; i++)
		euros += "\u20ac";
	const MessageLayout wrapped = layout(euros);
	CHECK(wrapped.lines.size() == 3 && wrapped.lines[0].text.size() == 30 && wrapped.lines[2].text.size() == 15);
	CHECK(layoutMessage("\u00f1\u00f1", 1.0f, 10, 10, measure).lines.size() == 2);

	// The small size only if the normal one doesn't fit
	const std::string long_ = "t\n" + std::string(30, 'x');
	CHECK(!layout(long_, 4).isSmall);
	const MessageLayout small = layout(long_, 3);
	CHECK(small.isSmall && !small.isCut && small.lines.size() == 4);

	// And if that doesn't either, a line is left to say it
	const MessageLayout cut = layout("1\n2\n3\n4\n5\n6", 3, 4);
	CHECK(cut.isSmall && cut.isCut && join(cut) == "*1|2|3|");
	CHECK(!layout("1\n2\n3\n4", 3, 4).isCut);

	// A badge takes the place of the start of the title, and only of the title
	const TitleIndent indent = {6, 50.0f, 40.0f};
	const auto withBadge = [&](std::string_view message) {
		return join(layoutMessage(message, 100.0f, 9, 9, measure, indent));
	};
	CHECK(withBadge("feat: abcde") == "*abcde|");
	CHECK(withBadge("feat: abcdefgh") == "*abcde|*fgh|");
	CHECK(withBadge("\nfeat: ab\nfeat: cdef") == "*ab|feat: cdef|");
	// The space after the colon is trimmed from a title of only a prefix
	CHECK(withBadge("feat: \n\nbody") == "*||body|");
	CHECK(getMessageTitle("\n  feat: x \n\nbody\n") == "  feat: x ");
	CHECK(getMessageTitle(" \n ").empty());
}
