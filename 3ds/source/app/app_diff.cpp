#include "app.hpp"

#include "ui.hpp"
#include "widgets.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>

// The diff of a file, in full screen or as a preview over its list

namespace {

namespace color = ui::color;

// The grid of the diff, on the top screen
constexpr float CELL_WIDTH = 8.0f;
constexpr float LINE_HEIGHT = 15.0f;
constexpr float CODE_SCALE = 0.5f;
// What is left of the edge of a line when it is scrolled to the side
constexpr float THIN_EDGE = 2.0f;
constexpr int VISIBLE_COLUMNS = 50;

constexpr int CIRCLE_MAX = 156;
constexpr int CIRCLE_DEAD_ZONE = 25;
constexpr float CIRCLE_LINES_PER_FRAME = 1.5f;
constexpr float CIRCLE_COLUMNS_PER_FRAME = 1.5f;

// From -1 to 1, and more precise near the center
float getCircleSpeed(int position)
{
	if (std::abs(position) < CIRCLE_DEAD_ZONE)
		return 0.0f;
	const float value = std::clamp(static_cast<float>(position) / CIRCLE_MAX, -1.0f, 1.0f);
	return value * std::abs(value);
}

const char* getStateName(FileState state)
{
	switch (state)
	{
	case FileState::Added:
		return "added";
	case FileState::Modified:
		return "modified";
	case FileState::Deleted:
		return "deleted";
	case FileState::Renamed:
		return "renamed";
	case FileState::TypeChange:
		return "type changed";
	case FileState::Untracked:
		return "untracked";
	case FileState::Conflicted:
		return "conflicted";
	default:
		return "changed";
	}
}

u32 getTokenColor(TokenKind kind)
{
	switch (kind)
	{
	case TokenKind::Keyword:
		return color::KEYWORD;
	case TokenKind::String:
		return color::STRING;
	case TokenKind::Comment:
		return color::COMMENT;
	case TokenKind::Number:
		return color::NUMBER;
	case TokenKind::Text:
		break;
	}
	return color::CODE;
}

// Why there are no lines to show
const char* getEmptyDiffMessage(const FileDiff& diff)
{
	switch (diff.kind)
	{
	case DiffKind::Text:
		break;
	case DiffKind::Binary:
		return "Binary or very big file: there is no text to show.";
	case DiffKind::Symlink:
		return "Symbolic link: its changes are not shown.";
	case DiffKind::Submodule:
		return "This is another repo inside this one, so its changes are not shown here.";
	case DiffKind::Conflict:
		return "This file has merge conflicts. Solve them on the PC to see its changes.";
	default:
		return "This version of the app can't show this kind of change.";
	}

	if (diff.truncated)
		return "The diff is too big to show.";
	switch (diff.status)
	{
	case FileState::Renamed:
		return "Renamed, with no changes in its content.";
	case FileState::Added:
	case FileState::Untracked:
	case FileState::Deleted:
		return "The file is empty.";
	default:
		return "Its content did not change. Only its permissions did.";
	}
}

} // namespace

// The circle pad only scrolls, also over a list that the D-pad moves
void App::scrollWithPad(const Input& input, int visibleLines)
{
	scrollDiff(-getCircleSpeed(input.circle.dy) * CIRCLE_LINES_PER_FRAME,
		getCircleSpeed(input.circle.dx) * CIRCLE_COLUMNS_PER_FRAME, visibleLines);
}

void App::updateDiff(const Input& input)
{
	scrollWithPad(input, DIFF_LINES);
	float lines = 0.0f;
	float columns = 0.0f;
	// Not KEY_UP and the rest, because they include the circle pad
	if (input.repeated & KEY_DUP)
		lines -= 1.0f;
	if (input.repeated & KEY_DDOWN)
		lines += 1.0f;
	if (input.repeated & KEY_DLEFT)
		columns -= 4.0f;
	if (input.repeated & KEY_DRIGHT)
		columns += 4.0f;
	if (input.repeated & KEY_L)
		lines -= DIFF_LINES - 1;
	if (input.repeated & KEY_R)
		lines += DIFF_LINES - 1;
	scrollDiff(lines, columns, DIFF_LINES);
}

void App::scrollDiff(float lines, float columns, int visibleLines)
{
	const int maxLine = std::max(loadedDiff.patch.getLineCount() - visibleLines, 0);
	const int maxColumn = std::max(loadedDiff.patch.getColumnCount() - VISIBLE_COLUMNS, 0);
	loadedDiff.topLine = std::clamp(loadedDiff.topLine + lines, 0.0f, static_cast<float>(maxLine));
	loadedDiff.leftColumn = std::clamp(loadedDiff.leftColumn + columns, 0.0f, static_cast<float>(maxColumn));
}

// The lines that fit from top down
void App::drawPatch(float top, int visibleLines) const
{
	const Patch& patch = loadedDiff.patch;
	const int firstLine = static_cast<int>(loadedDiff.topLine);
	const int firstColumn = static_cast<int>(loadedDiff.leftColumn);
	const int endLine = std::min(firstLine + visibleLines, patch.getLineCount());
	const int endColumn = firstColumn + VISIBLE_COLUMNS;

	ui::drawRect(0.0f, top, ui::TOP_WIDTH, ui::SCREEN_HEIGHT - top, color::CODE_BACKGROUND);
	for (int i = firstLine; i < endLine; i++)
	{
		const float y = top + static_cast<float>(i - firstLine) * LINE_HEIGHT;
		u32 textColor = color::CODE;
		u32 background = color::CODE_BACKGROUND;
		// Behind the "+" and "-", because the backgrounds are pale
		u32 edge = color::CODE_BACKGROUND;
		switch (patch.getType(i))
		{
		case PatchLineType::Added:
			background = color::ADDED_BACKGROUND;
			edge = color::ADDED_EDGE;
			break;
		case PatchLineType::Removed:
			background = color::REMOVED_BACKGROUND;
			edge = color::REMOVED_EDGE;
			break;
		case PatchLineType::Hunk:
			textColor = color::HUNK;
			background = color::HUNK_BACKGROUND;
			break;
		case PatchLineType::Note:
			textColor = color::MUTED;
			break;
		case PatchLineType::Context:
			break;
		}
		if (background != color::CODE_BACKGROUND)
			ui::drawRect(0.0f, y, ui::TOP_WIDTH, LINE_HEIGHT, background);
		if (edge != color::CODE_BACKGROUND)
			ui::drawRect(0.0f, y, firstColumn == 0 ? CELL_WIDTH : THIN_EDGE, LINE_HEIGHT, edge);

		const std::string_view line = patch.getLine(i);
		const bool isHighlighted = patch.isHighlighted(i);
		// From the start of the line, also when it is scrolled to the side
		SyntaxScanner scanner(line, 1, patch.getLanguage(), patch.getState(i));
		CellReader reader(line);
		Cell cell;
		while (reader.next(cell) && cell.column < endColumn)
		{
			if (cell.column < firstColumn)
				continue;
			const float x = static_cast<float>(cell.column - firstColumn) * CELL_WIDTH;
			// The "+" and "-" are not code
			const u32 cellColor = isHighlighted && cell.offset > 0 ? getTokenColor(scanner.getKind(cell.offset))
				: textColor;
			ui::drawCell(cell.character, x, y, CELL_WIDTH * static_cast<float>(cell.width), CODE_SCALE, cellColor);
		}
	}
	drawScrollBar(ui::TOP_WIDTH - 3.0f, top, ui::SCREEN_HEIGHT - top, loadedDiff.topLine, visibleLines, patch.getLineCount());
}

// The diff of the selected file, under a header that says which one it is
void App::drawPreview() const
{
	const PreviewKey key = getPreviewKey();
	const bool isCommit = screen == Screen::HistoryCommit;
	// In a commit the first row is the message, so the file is not the one of the row
	const ChangedFile* file = isCommit ? &details.files[*getFileIndex(detailsView.selected, details.files.size())]
		: getFile();

	constexpr float MARGIN_X = 6.0f;
	const float width = ui::TOP_WIDTH - 2.0f * MARGIN_X;
	ui::drawTextCut(file->path, MARGIN_X, 1.0f, ui::BODY, color::TEXT, width, ui::Cut::Start);

	const bool isShown = preview.isLoaded(key.target);
	const bool isIncomplete = isShown && loadedDiff.diff.truncated && loadedDiff.patch.getLineCount() > 0;
	const std::string state = std::string(getStateName(file->status)) + (isIncomplete ? ", incomplete" : "");
	const float stateWidth = ui::measureText(state, ui::BODY);
	ui::drawText(state, ui::TOP_WIDTH - MARGIN_X - stateWidth, 17.0f, ui::BODY,
		isIncomplete ? color::WARNING : getStateColor(file->status));

	const bool isListCut = isCommit ? details.truncated : repoStatus.truncated;
	std::string note = isCommit ? details.info.shortHash + "   " + details.info.date
		: getRepo().name + "   " + getBranchText(repoStatus.branch);
	if (isListCut)
		note = "Only " + std::to_string(isCommit ? details.files.size() : repoStatus.files.size()) + " of "
			+ std::to_string(isCommit ? details.total : repoStatus.total) + " files are listed";
	ui::drawTextCut(note, MARGIN_X, 17.0f, ui::BODY, isListCut ? color::WARNING : color::MUTED,
		width - stateWidth - MARGIN_X);
	ui::drawRect(0.0f, PREVIEW_Y - 1.0f, ui::TOP_WIDTH, 1.0f, color::BAR);

	const float textWidth = ui::TOP_WIDTH - 48.0f;
	// Before the diff, which can be the one of an older version
	if (preview.hasFailed(key.target))
	{
		ui::drawText("Can't load the preview", 24.0f, 60.0f, ui::TITLE, color::ERROR);
		ui::drawParagraph(previewError, 24.0f, 88.0f, ui::BODY, color::TEXT, textWidth, 7);
		return;
	}
	// Never what was loaded for another file
	if (isShown)
	{
		if (loadedDiff.patch.getLineCount() > 0)
			return drawPatch(PREVIEW_Y, PREVIEW_LINES);
		ui::drawParagraph(getEmptyDiffMessage(loadedDiff.diff), 24.0f, 90.0f, ui::BODY, color::MUTED, textWidth, 4);
		return;
	}
	ui::drawText("Loading preview...", 24.0f, 90.0f, ui::BODY, color::MUTED);
}

void App::drawDiff() const
{
	if (loadedDiff.patch.getLineCount() == 0)
		return drawTopMessage("Nothing to show", color::ACCENT, getEmptyDiffMessage(loadedDiff.diff));
	drawPatch(0.0f, DIFF_LINES);
}

void App::drawDiffDetails() const
{
	const float width = ui::BOTTOM_WIDTH - 2.0f * MARGIN;
	drawBar(getRepo().name);

	const FileDiff& diff = loadedDiff.diff;
	const Patch& patch = loadedDiff.patch;
	float y = ui::drawParagraph(diff.path, MARGIN, 32.0f, ui::BODY, color::TEXT, width, 3) + 2.0f;
	if (diff.oldPath)
		y = ui::drawParagraph("Before: " + *diff.oldPath, MARGIN, y, ui::SMALL, color::MUTED, width, 2) + 2.0f;

	const std::string change = std::string("Change: ") + getStateName(diff.status);
	ui::drawText(change, MARGIN, y, ui::BODY, getStateColor(diff.status));

	if (diff.truncated)
		ui::drawParagraph("Incomplete: the end of the diff, or of some long lines, is missing.", MARGIN, 134.0f,
			ui::BODY, color::WARNING, width, 2);

	const int lineCount = patch.getLineCount();
	if (lineCount > 0)
	{
		const int firstLine = static_cast<int>(loadedDiff.topLine);
		const int firstColumn = static_cast<int>(loadedDiff.leftColumn);
		const int columnCount = patch.getColumnCount();
		const std::string position = "Lines " + std::to_string(firstLine + 1) + "-"
			+ std::to_string(std::min(firstLine + DIFF_LINES, lineCount)) + " of " + std::to_string(lineCount)
			+ "    Columns " + std::to_string(firstColumn + 1) + "-"
			+ std::to_string(std::min(firstColumn + VISIBLE_COLUMNS, columnCount)) + " of " + std::to_string(columnCount);
		ui::drawText(position, MARGIN, 194.0f, ui::SMALL, color::MUTED);
	}
	// A diff of the history has no box
	const ChangedFile* file = screen == Screen::Diff ? getFile() : nullptr;
	if (hasBoxes() && file)
	{
		const bool isChecked = findSelection().isChecked(*file);
		constexpr float BOX_Y = 166.0f;
		drawBox(BOX_Y, isChecked ? Mark::All : Mark::None, file->blocked.has_value());
		ui::drawText(file->blocked ? "Can't be committed" : isChecked ? "Checked" : "Not checked", BOX_HIT_WIDTH + 2.0f,
			BOX_Y + 4.0f, ui::BODY, color::TEXT);
	}

	if (hasRefreshFailed)
		drawFooterText("Can't update, trying again...   B Back", color::ERROR);
	else if (hasBoxes() && screen == Screen::Diff)
		drawFooterText("SELECT Check   L/R Page   B Back   X Reload");
	else
		drawFooterText("Pad Scroll   L/R Page   B Back   X Reload");
}
