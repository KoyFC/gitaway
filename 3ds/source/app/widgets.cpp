#include "widgets.hpp"

#include <string>

namespace color = ui::color;

void drawBar(std::string_view title, std::string_view note)
{
	ui::drawRect(0.0f, 0.0f, ui::BOTTOM_WIDTH, BAR_HEIGHT, color::BAR);
	const float noteWidth = ui::measureText(note, ui::SMALL);
	ui::drawText(note, ui::BOTTOM_WIDTH - MARGIN - noteWidth, 6.0f, ui::SMALL, color::MUTED);
	ui::drawTextCut(title, MARGIN, 4.0f, ui::BODY, color::ACCENT, ui::BOTTOM_WIDTH - 3.0f * MARGIN - noteWidth, ui::Cut::Start);
}

void drawTabs(Tab current, std::string_view changesNote)
{
	ui::drawRect(0.0f, 0.0f, ui::BOTTOM_WIDTH, BAR_HEIGHT, color::BAR);
	const float currentX = current == Tab::History ? TAB_WIDTH : 0.0f;
	ui::drawRect(currentX + 2.0f, 2.0f, TAB_WIDTH - 4.0f, BAR_HEIGHT - 2.0f, color::BACKGROUND);

	const std::string changes = "Changes" + (changesNote.empty() ? "" : " (" + std::string(changesNote) + ")");
	ui::drawText(changes, MARGIN, 4.0f, ui::BODY, current == Tab::Changes ? color::ACCENT : color::MUTED);
	ui::drawText("History", TAB_WIDTH + MARGIN, 4.0f, ui::BODY, current == Tab::History ? color::ACCENT : color::MUTED);
}

void drawFooter(std::string_view text, u32 textColor)
{
	ui::drawRect(0.0f, FOOTER_Y, ui::BOTTOM_WIDTH, ui::SCREEN_HEIGHT - FOOTER_Y, color::BAR);
	ui::drawText(text, MARGIN, FOOTER_Y + 4.0f, ui::SMALL, textColor);
}

void drawScrollBar(float x, float y, float height, float position, int visible, int count)
{
	if (count <= visible)
		return;
	const float size = std::max(height * static_cast<float>(visible) / static_cast<float>(count), 8.0f);
	const float offset = (height - size) * position / static_cast<float>(count - visible);
	ui::drawRect(x, y + offset, 3.0f, size, color::MUTED);
}

void drawTopMessage(std::string_view title, u32 titleColor, std::string_view text, std::string_view note)
{
	const float width = ui::TOP_WIDTH - 48.0f;
	ui::drawText(title, 24.0f, 70.0f, ui::TITLE, titleColor);
	const float y = ui::drawParagraph(text, 24.0f, 98.0f, ui::BODY, color::TEXT, width, 7);
	ui::drawParagraph(note, 24.0f, y + 8.0f, ui::BODY, color::MUTED, width, 2);
}

void drawBox(float y, Mark mark, bool isBlocked)
{
	constexpr float SIZE = 14.0f;
	const float x = MARGIN;
	const float top = y + 5.0f;
	if (mark == Mark::None || isBlocked)
	{
		ui::drawRect(x, top, SIZE, SIZE, isBlocked ? color::MUTED : color::TEXT);
		ui::drawRect(x + 2.0f, top + 2.0f, SIZE - 4.0f, SIZE - 4.0f, color::BACKGROUND);
		return;
	}
	ui::drawRect(x, top, SIZE, SIZE, color::ACCENT);
	if (mark == Mark::Some)
	{
		ui::drawRect(x + 3.0f, top + 6.0f, SIZE - 6.0f, 2.0f, color::BACKGROUND);
		return;
	}
	// A tick, made of small steps
	for (int i = 0; i < 3; i++)
		ui::drawRect(x + 2.0f + static_cast<float>(i), top + 6.0f + static_cast<float>(i), 2.0f, 2.0f, color::BACKGROUND);
	for (int i = 0; i < 6; i++)
		ui::drawRect(x + 5.0f + static_cast<float>(i), top + 8.0f - static_cast<float>(i), 2.0f, 2.0f, color::BACKGROUND);
}

// The same letters as "git status --short"
std::string_view getStateLetter(FileState state)
{
	switch (state)
	{
	case FileState::Added:
		return "A";
	case FileState::Modified:
		return "M";
	case FileState::Deleted:
		return "D";
	case FileState::Renamed:
		return "R";
	case FileState::TypeChange:
		return "T";
	case FileState::Conflicted:
		return "U";
	default:
		return "?";
	}
}

u32 getStateColor(FileState state)
{
	switch (state)
	{
	case FileState::Added:
	case FileState::Untracked:
		return color::STAGED;
	case FileState::Deleted:
	case FileState::Conflicted:
		return color::REMOVED;
	default:
		return color::UNSTAGED;
	}
}

std::string getBranchText(const std::optional<std::string>& branch)
{
	return branch ? "Branch: " + *branch : "No branch (detached HEAD)";
}
