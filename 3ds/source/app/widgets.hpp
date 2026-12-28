#pragma once

#include "api.hpp"
#include "conventional_commit.hpp"
#include "list_view.hpp"
#include "message_layout.hpp"
#include "selection.hpp"
#include "ui.hpp"

#include <algorithm>
#include <string_view>

// Pieces that several screens have

constexpr float MARGIN = 10.0f;
constexpr float FOOTER_Y = 218.0f;
// Of a commit message, on the top screen
constexpr float MESSAGE_WIDTH = ui::TOP_WIDTH - 48.0f;

void drawBar(std::string_view title, std::string_view note = {});
// In place of the bar. changesNote is how many files have changes, if it is known.
void drawTabs(Tab current, std::string_view changesNote = {});
void drawFooter(std::string_view text, u32 color = ui::color::MUTED);
void drawScrollBar(float x, float y, float height, float position, int visible, int count);
void drawTopMessage(std::string_view title, u32 titleColor, std::string_view text, std::string_view note = {});
// The box of a row that starts at y. A blocked one is empty and grey.
void drawBox(float y, Mark mark, bool isBlocked = false);

std::string_view getStateLetter(FileState state);
std::string getBranchText(const std::optional<std::string>& branch);

// The badge that a commit title starts with. Its views are parts of the title.
struct TitleBadge
{
	ConventionalCommit commit;
	// With the prefix, the scope and the space after them
	float width;
};

// Nothing if the title doesn't have one, or it doesn't fit in maxWidth
std::optional<TitleBadge> getTitleBadge(std::string_view title, float scale, float maxWidth);
// Returns where the rest of the title goes
float drawTitleBadge(const TitleBadge& badge, float x, float y, float scale);
// The room for the badge of a message of MESSAGE_WIDTH, in both sizes
TitleIndent getTitleIndent(std::string_view message, float maxWidth);
// For the room below y, leaving reservedLines free
MessageLayout layoutCommitMessage(std::string_view message, float y, size_t reservedLines);
// Under a divider. title is the start of what was laid out, for its badge.
void drawMessageLines(const MessageLayout& layout, std::string_view title, float y, bool isCut);
// A changed file of a list, with the letter of its state at the right
void drawFileRow(const ChangedFile& file, float x, float y);
u32 getStateColor(FileState state);
// Draws the selection and the scroll bar. drawRow gets the index and the y of each row.
template <typename DrawRow>
void drawList(const ListView& list, float listY, DrawRow drawRow)
{
	const int end = std::min(list.top + list.rows, list.count);
	for (int i = list.top; i < end; i++)
	{
		const float y = listY + static_cast<float>(i - list.top) * ROW_HEIGHT;
		if (i == list.selected)
			ui::drawRect(4.0f, y, ui::BOTTOM_WIDTH - 12.0f, ROW_HEIGHT - 2.0f, ui::color::SELECTED);
		drawRow(static_cast<size_t>(i), y);
	}
	drawScrollBar(ui::BOTTOM_WIDTH - 5.0f, listY, ROW_HEIGHT * static_cast<float>(list.rows),
		static_cast<float>(list.top), list.rows, list.count);
}
