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

namespace {

// A longer word before a colon is left as text
constexpr size_t MAX_BADGE_TYPE = 12;
constexpr float MAX_SCOPE_WIDTH = 80.0f;
// Left for the rest of the title, or the badge is not worth it
constexpr float MIN_TITLE_WIDTH = 40.0f;
constexpr float BADGE_PADDING = 3.0f;
constexpr float BADGE_GAP = 4.0f;

// The same space between lines as in the paragraphs
constexpr float LINE_FACTOR = 30.0f;

std::string getBadgeLabel(const ConventionalCommit& commit)
{
	return std::string(commit.type) + (commit.isBreaking ? "!" : "");
}

} // namespace

std::optional<TitleBadge> getTitleBadge(std::string_view title, float scale, float maxWidth)
{
	const std::optional<ConventionalCommit> commit = parseConventionalCommit(title);
	if (!commit || commit->type.size() > MAX_BADGE_TYPE)
		return std::nullopt;

	float width = ui::measureText(commit->prefix, scale) + ui::measureText(getBadgeLabel(*commit), scale)
		+ 2.0f * BADGE_PADDING + BADGE_GAP;
	if (!commit->scope.empty())
		width += std::min(ui::measureText(commit->scope, scale), MAX_SCOPE_WIDTH) + BADGE_GAP;
	if (width + MIN_TITLE_WIDTH > maxWidth)
		return std::nullopt;
	return TitleBadge{*commit, width};
}

float drawTitleBadge(const TitleBadge& badge, float x, float y, float scale)
{
	const ConventionalCommit& commit = badge.commit;
	const float end = x + badge.width;
	ui::drawText(commit.prefix, x, y, scale, color::TEXT);
	x += ui::measureText(commit.prefix, scale);

	const std::optional<BadgeColors> colors = getBadgeColors(commit.type);
	const std::string label = getBadgeLabel(commit);
	const float width = ui::measureText(label, scale) + 2.0f * BADGE_PADDING;
	const float height = 28.0f * scale;
	// Invisible on the screen, and it sets the yellow badges apart from a selected row
	ui::drawRect(x - 1.0f, y, width + 2.0f, height + 2.0f, color::BACKGROUND);
	ui::drawRect(x, y + 1.0f, width, height, colors ? color::rgb(colors->background) : color::BAR);
	ui::drawText(label, x + BADGE_PADDING, y, scale, colors ? color::rgb(colors->text) : color::TEXT);
	if (!commit.scope.empty())
		ui::drawTextCut(commit.scope, x + width + BADGE_GAP, y, scale, color::MUTED, MAX_SCOPE_WIDTH);
	return end;
}

TitleIndent getTitleIndent(std::string_view message, float maxWidth)
{
	const std::string_view title = getMessageTitle(message);
	TitleIndent indent;
	if (const std::optional<TitleBadge> badge = getTitleBadge(title, ui::BODY, maxWidth))
	{
		indent.skip = title.size() - badge->commit.rest.size();
		indent.width = badge->width;
		indent.smallWidth = getTitleBadge(title, ui::SMALL, maxWidth)->width;
	}
	return indent;
}

MessageLayout layoutCommitMessage(std::string_view message, float y, size_t reservedLines)
{
	const float height = ui::SCREEN_HEIGHT - y - 4.0f;
	return layoutMessage(message, MESSAGE_WIDTH,
		static_cast<size_t>(height / (LINE_FACTOR * ui::BODY)) - reservedLines,
		static_cast<size_t>(height / (LINE_FACTOR * ui::SMALL)) - reservedLines,
		[](std::string_view text, bool isSmall) { return ui::measureText(text, isSmall ? ui::SMALL : ui::BODY); },
		getTitleIndent(message, MESSAGE_WIDTH));
}

void drawMessageLines(const MessageLayout& layout, std::string_view title, float y, bool isCut)
{
	ui::drawRect(24.0f, y - 4.0f, MESSAGE_WIDTH, 1.0f, color::BAR);

	const float scale = layout.isSmall ? ui::SMALL : ui::BODY;
	const std::optional<TitleBadge> badge = getTitleIndent(title, MESSAGE_WIDTH).skip == 0 ? std::nullopt
		: getTitleBadge(getMessageTitle(title), scale, MESSAGE_WIDTH);
	for (const MessageLine& line : layout.lines)
	{
		float x = 24.0f;
		if (badge && &line == layout.lines.data())
			x = drawTitleBadge(*badge, x, y, scale);
		ui::drawText(line.text, x, y, scale, line.isTitle ? color::ACCENT : color::TEXT);
		y += LINE_FACTOR * scale;
	}
	if (isCut)
		ui::drawText("The end of the message is not shown", 24.0f, y, scale, color::WARNING);
}

void drawFileRow(const ChangedFile& file, float x, float y)
{
	const float stateX = ui::BOTTOM_WIDTH - 28.0f;
	ui::drawTextCut(file.path, x, y + 4.0f, ui::BODY, color::TEXT, stateX - MARGIN - x, ui::Cut::Start);
	ui::drawText(getStateLetter(file.status), stateX, y + 4.0f, ui::BODY, getStateColor(file.status));
}
