#include "app.hpp"

#include "ui.hpp"
#include "widgets.hpp"

// The history tab, and the message and files of one of its commits

namespace {

namespace color = ui::color;

// Where the message of a commit goes, on the top screen
constexpr float MESSAGE_Y = 48.0f;

} // namespace

bool App::updateTabs(const Input& input)
{
	Tab tab = Tab::None;
	if (input.down & KEY_TOUCH)
		tab = hitTab(static_cast<float>(input.touch.px), static_cast<float>(input.touch.py));
	// There are two, so both buttons go to the other one
	if (input.down & (KEY_L | KEY_R))
		tab = screen == Screen::Files ? Tab::History : Tab::Changes;
	if (tab == Tab::None)
		return false;
	showTab(tab);
	return true;
}

// The position, the selection and the draft of the other tab are kept
void App::showTab(Tab tab)
{
	const Screen target = tab == Tab::History ? Screen::History : Screen::Files;
	if (target == screen)
		return;

	leaveScreen();
	moreError.clear();
	screen = target;

	// The history doesn't refresh by itself, but the list of changes tells when it moved
	const bool isLoaded = screen == Screen::Files ? hasStatus : hasHistory && historySnapshot == repoStatus.snapshot;
	if (!isLoaded)
		load();
}

void App::startLoadMore()
{
	task = Task::More;
	// From the first commit, so that new ones don't move the pages
	send(historyTarget(getRepo().id, history.commits.front().hash, history.commits.size()), "");
}

// A failure keeps the commits that are listed
void App::finishLoadMore()
{
	task = Task::None;
	HistoryPage page;
	if (request.getError() == RequestError::None && request.getStatus() == 200 && parseHistory(request.getBody(), page))
		history.append(std::move(page));
	else if (request.getError() == RequestError::None && request.getStatus() == 404)
		moreError = "The history changed.   X Reload";
	else
		moreError = "Can't load more. Down: retry";
	request.cancel();
}

void App::updateHistory(const Input& input)
{
	if (input.down & KEY_DOWN)
		moreError.clear();
	updateList(history.view, input);
}

void App::layoutDetails()
{
	const std::string message = details.body.empty() ? details.info.summary : details.info.summary + "\n\n" + details.body;
	// One line less, to say that the end is missing
	detailsMessage = layoutCommitMessage(message, MESSAGE_Y, 1);
}

void App::drawHistoryDetails() const
{
	const CommitInfo* commit = history.getSelected();
	if (!commit)
		return drawTopMessage("No commits", color::ACCENT, "This branch has no commits yet.");

	const float width = ui::TOP_WIDTH - 48.0f;
	ui::drawTextCut(getRepo().name, 24.0f, 12.0f, ui::BODY, color::ACCENT, width, ui::Cut::Start);
	std::string_view title = commit->summary;
	float indent = 0.0f;
	if (const std::optional<TitleBadge> badge = getTitleBadge(title, ui::BODY, width))
	{
		indent = drawTitleBadge(*badge, 24.0f, 40.0f, ui::BODY) - 24.0f;
		title = badge->commit.rest;
	}
	float y = ui::drawParagraph(title, 24.0f, 40.0f, ui::BODY, color::TEXT, width, 7, indent) + 8.0f;
	ui::drawTextCut(commit->author, 24.0f, y, ui::BODY, color::MUTED, width);
	ui::drawText(commit->date + "   " + commit->shortHash, 24.0f, y + 18.0f, ui::BODY, color::MUTED);
	if (history.isFull())
		ui::drawText("Only the newest " + std::to_string(history.commits.size()) + " commits are listed.", 24.0f, 214.0f,
			ui::BODY, color::WARNING);
}

void App::drawHistoryList() const
{
	drawTabs(Tab::History, hasStatus ? std::to_string(repoStatus.total) : "");
	drawList(history.view, LIST_Y, [this](size_t index, float y) {
		std::string_view title = history.commits[index].summary;
		const float width = ui::BOTTOM_WIDTH - 3.0f * MARGIN;
		float x = MARGIN;
		if (const std::optional<TitleBadge> badge = getTitleBadge(title, ui::BODY, width))
		{
			x = drawTitleBadge(*badge, x, y + 4.0f, ui::BODY);
			title = badge->commit.rest;
		}
		ui::drawTextCut(title, x, y + 4.0f, ui::BODY, color::TEXT, MARGIN + width - x);
	});

	if (!moreError.empty())
		drawFooterText(moreError, color::ERROR);
	else if (task == Task::More)
		drawFooterText("Loading more...   A Open   B Back");
	else
		drawFooterText("A Open   B Back   X Reload   L/R Tab");
}

void App::drawCommitMessage() const
{
	const CommitInfo& commit = details.info;
	ui::drawText(commit.shortHash + "   " + commit.date, 24.0f, 8.0f, ui::BODY, color::ACCENT);
	ui::drawTextCut(commit.author, 24.0f, 25.0f, ui::BODY, color::MUTED, MESSAGE_WIDTH);
	// The badge is of the same title that was laid out
	drawMessageLines(detailsMessage, commit.summary, MESSAGE_Y, detailsMessage.isCut || details.isMessageCut);
}

void App::drawCommitFiles() const
{
	const std::string count = std::to_string(details.total) + (details.total == 1 ? " file" : " files");
	drawBar("Commit " + details.info.shortHash,
		details.truncated ? std::to_string(details.files.size()) + " of " + count : count);
	if (details.files.empty())
		ui::drawText("This commit changes no files.", MARGIN, LIST_Y + ROW_HEIGHT + 4.0f, ui::BODY, color::MUTED);

	drawList(detailsView, LIST_Y, [this](size_t row, float y) {
		const std::optional<size_t> index = getFileIndex(static_cast<int>(row), details.files.size());
		if (!index)
		{
			ui::drawText("Message", MARGIN, y + 4.0f, ui::BODY, color::ACCENT);
			return;
		}
		drawFileRow(details.files[*index], MARGIN, y);
	});
	if (getFileIndex(detailsView.selected, details.files.size()))
		drawFooterText("A Open   B Back   X Reload   Pad Scroll");
	else
		drawFooterText("B Back   X Reload");
}
