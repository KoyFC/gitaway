#pragma once

#include <functional>
#include <string>
#include <string_view>
#include <vector>

struct MessageLine
{
	std::string text;
	// Part of the first line of the message
	bool isTitle = false;
};

// A commit message split in lines that fit on the screen
struct MessageLayout
{
	std::vector<MessageLine> lines;
	bool isSmall = false;
	// The end is missing. A line has to be left free to say it.
	bool isCut = false;
};

// The width of a text, in the normal size or in the small one
using MeasureText = std::function<float(std::string_view text, bool isSmall)>;

// It uses the small size only if the normal one doesn't fit. maxLines and
// maxSmallLines are how many lines of each size there is room for.
MessageLayout layoutMessage(std::string_view message, float maxWidth, size_t maxLines, size_t maxSmallLines,
	const MeasureText& measure);
