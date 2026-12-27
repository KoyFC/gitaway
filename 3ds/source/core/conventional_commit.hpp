#pragma once

#include <cstdint>
#include <optional>
#include <string_view>

// "type(scope)!: " at the start of a commit title, read as Desktop Plus does.
// The views are parts of the title.
struct ConventionalCommit
{
	// "fixup! ", "Revert \"" and the like, which stay as text
	std::string_view prefix;
	// As written. Any word is one.
	std::string_view type;
	// Empty without one
	std::string_view scope;
	bool isBreaking = false;
	// What follows the colon
	std::string_view rest;
};

std::optional<ConventionalCommit> parseConventionalCommit(std::string_view title);

// As 0xRRGGBB
struct BadgeColors
{
	uint32_t background;
	uint32_t text;
};

// Nothing for a type without a color of its own
std::optional<BadgeColors> getBadgeColors(std::string_view type);
