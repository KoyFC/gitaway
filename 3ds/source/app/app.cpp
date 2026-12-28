#include "app.hpp"

#include "clock.hpp"
#include "error_messages.hpp"
#include "ui.hpp"
#include "widgets.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <utility>

namespace {

namespace color = ui::color;

static_assert(STICK_KEYS == (KEY_CPAD_UP | KEY_CPAD_DOWN | KEY_CPAD_LEFT | KEY_CPAD_RIGHT | KEY_CSTICK_UP
	| KEY_CSTICK_DOWN | KEY_CSTICK_LEFT | KEY_CSTICK_RIGHT));
// The ones that move a list with a preview
constexpr u32 DPAD_KEYS = KEY_DUP | KEY_DDOWN | KEY_DLEFT | KEY_DRIGHT;

// Counted from the end of the last one
constexpr uint64_t REFRESH_INTERVAL_MS = 5'000;
// On a slow network, it waits this many times what the last one took
constexpr uint64_t REFRESH_DURATION_FACTOR = 4;
// It must be less than the time that the connection stays open without use
constexpr uint64_t MAX_REFRESH_INTERVAL_MS = 60'000;
// Without Wi-Fi nothing is sent, and it comes back soon after opening the lid
constexpr uint64_t WIFI_RETRY_MS = 2'000;

} // namespace

void App::update(const Input& input)
{
	// Nothing of what follows goes on meanwhile: there is no connection, nor a search
	if (screen == Screen::Pair)
		return updatePairing(input);
	// A press on the frame where a list arrives was meant for what was drawn before
	bool isListNew = false;
	if (state == State::Loading && request.isFinished())
	{
		const Screen shown = screen;
		finishLoad();
		isListNew = isRepoTab() || screen == Screen::HistoryCommit;
		// The press was for the list of computers
		if (shown == Screen::Computers && screen == Screen::Repos)
			isListNew = true;
	}
	// The same when one is found
	if (screen == Screen::Computers && updateSearch())
		isListNew = true;
	if (needsKeyboard)
		return editMessage();
	if (state == State::Writing && request.isFinished())
		finishWrite();
	if (state == State::Checking && request.isFinished())
		finishCheck();
	preview.select(getPreviewKey(), getTimeMs());
	if (task != Task::None && request.isFinished())
	{
		switch (task)
		{
		case Task::Refresh:
		{
			const std::string shownEtag = etag;
			finishRefresh();
			isListNew = etag != shownEtag;
			break;
		}
		case Task::More:
			finishLoadMore();
			break;
		case Task::Preview:
			finishPreview();
			break;
		case Task::None:
			break;
		}
	}
	// A new list can have moved the selection
	preview.select(getPreviewKey(), getTimeMs());
	restoreDiff();
	if (state == State::Ready && task == Task::None)
	{
		if (screen == Screen::History && moreError.empty() && history.needsMore())
			startLoadMore();
		// Not in the list of repos, because the server has to search all its folders.
		// Not in the review, which keeps what it opened with.
		else if ((screen == Screen::Files || screen == Screen::Diff) && getTimeMs() >= nextRefreshTime)
			startRefresh();
		// A refresh is not due again right away, so this one gets its turn
		else if (hasPreview() && preview.isDue(getTimeMs(), input.held & DPAD_KEYS))
			startPreview();
	}

	// After the results, so that a press on the same frame doesn't reach what they show
	if (gate.isBlocked((input.held & ~STICK_KEYS) != 0))
		return;
	if (isListNew)
		return;
	if (input.down & KEY_START)
		return pressStart();
	if (input.down)
		isExitArmed = false;
	if (state != State::Loading && state != State::Failed && state != State::Ready)
		return updateWrite(input);
	if (screen == Screen::Computers)
		return updateComputers(input);

	if (isRepoTab() && updateTabs(input))
		return;
	if (input.down & KEY_B)
		return goBack();
	if (state == State::Loading)
		return;
	if (input.down & KEY_X)
	{
		preview.retry();
		// The review doesn't reload, and a refused commit would be refused again
		if (screen != Screen::Commit || (state == State::Failed && canRetry))
			load();
		return;
	}
	if (state == State::Failed)
		return;

	switch (screen)
	{
	// Handled before
	case Screen::Computers:
	case Screen::Pair:
		break;
	case Screen::Repos:
		return updateList(repoView, input);
	case Screen::Files:
		return updateFileList(input);
	case Screen::Diff:
		if (input.down & KEY_SELECT && hasBoxes() && getFile())
			return toggleFile(fileView.selected);
		return updateDiff(input);
	case Screen::Commit:
		if (input.down & KEY_Y)
			return editMessage();
		// Only a new press of A sends it
		if (input.down & KEY_A)
			sendCommit();
		return;
	case Screen::History:
		return updateHistory(input);
	case Screen::HistoryCommit:
		return updateList(detailsView, input);
	case Screen::HistoryDiff:
		return updateDiff(input);
	}
}

void App::pressStart()
{
	const bool isWriting = state == State::Writing || state == State::Checking;
	isExiting = isExitArmed || !(isWriting || kept.hasUnsent());
	isExitArmed = true;
}

void App::stopRequest()
{
	// There is one job at a time, so this ends a search too
	computers.stopSearch();
	request.cancel();
	task = Task::None;
	preview.cancel();
}

void App::stopScreenRequest()
{
	if (task != Task::Preview)
		stopRequest();
}

void App::load()
{
	stopRequest();
	moreError.clear();
	state = State::Loading;
	etag.clear();

	send(getTarget(), "");
}

void App::finishLoad()
{
	const int status = request.getStatus();
	if (request.getError() != RequestError::None)
		return fail(getRequestErrorMessage());
	if (status != 200)
	{
		const bool isRefused = screen == Screen::Commit && (status == 403 || status == 409);
		fail(getRefusalMessage());
		if (isRefused)
		{
			failureTitle = "Can't commit";
			canRetry = false;
		}
		return;
	}
	if (!parseResponse())
		return fail("The response could not be read. The app and the server may be different versions.");

	const uint64_t durationMs = request.getDurationMs();
	request.cancel();
	state = State::Ready;
	scheduleRefresh(false, durationMs);
	if (screen == Screen::Commit)
		openReview();
}

void App::startRefresh()
{
	task = Task::Refresh;
	send(getTarget(), etag);
}

void App::finishRefresh()
{
	const RequestError error = request.getError();
	const int status = request.getStatus();
	const uint64_t durationMs = request.getDurationMs();
	task = Task::None;

	// The content is not valid any more, as when the file was committed
	if (status >= 400 && status < 500)
		return fail(getStatusMessage(status, parseErrorMessage(request.getBody()), screen == Screen::Diff));

	const bool isUpdated = status == 304 || (status == 200 && parseResponse());
	request.cancel();
	scheduleRefresh(!isUpdated, durationMs);
	if (error == RequestError::NoWifi)
		nextRefreshTime = getTimeMs() + WIFI_RETRY_MS;
}

PreviewKey App::getPreviewKey() const
{
	if (screen == Screen::Files || screen == Screen::Diff)
	{
		const ChangedFile* file = getFile();
		return file ? PreviewKey{diffTarget(getRepo().id, file->path), file->version} : PreviewKey{};
	}
	if (screen == Screen::HistoryCommit || screen == Screen::HistoryDiff)
	{
		const std::optional<size_t> index = getFileIndex(detailsView.selected, details.files.size());
		// A commit never changes
		if (index)
			return {historyDiffTarget(getRepo().id, details.info.hash, details.files[*index].path), ""};
	}
	return {};
}

void App::startPreview()
{
	task = Task::Preview;
	send(preview.start(), "");
}

// Nothing of the list changes, whatever happens
void App::finishPreview()
{
	task = Task::None;
	const int status = request.getStatus();
	const bool hasAnswer = request.getError() == RequestError::None;
	FileDiff newDiff;
	const bool isOk = hasAnswer && status == 200 && parseFileDiff(request.getBody(), newDiff);
	const PreviewKey key = getPreviewKey();
	const PreviewKey asked = preview.getInFlight();
	if (preview.finish(isOk))
	{
		// The same file keeps its place
		if (!preview.isLoaded(key.target))
		{
			stashDiff();
			loadedDiff.topLine = 0.0f;
			loadedDiff.leftColumn = 0.0f;
		}
		loadedDiff.setContent(std::move(newDiff), request.getEtag());
		preview.store(key, loadedDiff.diff.version);
		scrollDiff(0.0f, 0.0f, PREVIEW_LINES);
	}
	else if (preview.hasFailed(key.target))
	{
		if (!hasAnswer)
			previewError = getRequestErrorMessage();
		else if (status == 200)
			previewError = "The response could not be read.";
		else
			previewError = getStatusMessage(status, parseErrorMessage(request.getBody()), true,
				screen == Screen::HistoryCommit);
		// The file is not in the list any more
		if (hasAnswer && status == 404 && screen == Screen::Files)
			nextRefreshTime = 0;
	}
	else if (isOk && !asked.target.empty())
	{
		// Of a file that is not selected any more, but it has already been paid for
		if (preview.isLoaded(asked.target))
			stashDiff();
		LoadedDiff loaded;
		loaded.key = asked;
		loaded.answeredVersion = newDiff.version;
		loaded.setContent(std::move(newDiff), request.getEtag());
		// The same file keeps its place
		if (const std::optional<LoadedDiff> old = diffCache.take(asked.target))
		{
			loaded.topLine = old->topLine;
			loaded.leftColumn = old->leftColumn;
		}
		diffCache.put(std::move(loaded));
	}
	request.cancel();
}

void App::stashDiff()
{
	if (preview.getLoaded().target.empty())
		return;
	loadedDiff.key = preview.getLoaded();
	loadedDiff.answeredVersion = preview.getAnsweredVersion();
	// Not only moved, which would keep its place and its width
	diffCache.put(std::exchange(loadedDiff, {}));
	preview.reset();
}

// It can be of an older version of the file, which is then asked for again
void App::restoreDiff()
{
	const std::string target = getPreviewKey().target;
	if (!hasPreview() || target.empty() || preview.isLoaded(target))
		return;
	std::optional<LoadedDiff> kept = diffCache.take(target);
	if (!kept)
		return;
	stashDiff();
	loadedDiff = std::move(*kept);
	preview.store(loadedDiff.key, loadedDiff.answeredVersion);
	scrollDiff(0.0f, 0.0f, PREVIEW_LINES);
}

void App::scheduleRefresh(bool failed, uint64_t durationMs)
{
	hasRefreshFailed = failed;
	refreshFailures = failed ? std::min(refreshFailures + 1, 4) : 0;
	const uint64_t interval = failed ? REFRESH_INTERVAL_MS << refreshFailures
		: std::max(REFRESH_INTERVAL_MS, durationMs * REFRESH_DURATION_FACTOR);
	nextRefreshTime = getTimeMs() + std::min(interval, MAX_REFRESH_INTERVAL_MS);
}

std::string App::getRequestErrorMessage()
{
	const RequestError error = request.getError();
	const std::string& detail = request.getErrorDetail();
	const char* message = error == RequestError::Http ? getHttpErrorMessage(request.getHttpError()) : nullptr;
	if (!message && connection.route == Route::Lan)
		message = getLanErrorMessage(error);
	if (!message)
		message = getConnectionErrorMessage(error, connection.route == Route::Tailscale);
	return std::string(message) + (detail.empty() || error == RequestError::NoWifi ? "" : " (" + detail + ")");
}

std::string App::getRefusalMessage() const
{
	const bool isHistory = screen == Screen::History || screen == Screen::HistoryCommit || screen == Screen::HistoryDiff;
	return getStatusMessage(request.getStatus(), parseErrorMessage(request.getBody()), screen == Screen::Diff,
		isHistory);
}

// If it returns false, the previous content has not changed
bool App::parseResponse()
{
	const std::string_view body = request.getBody();
	switch (screen)
	{
	case Screen::Computers:
	case Screen::Repos:
	{
		RepoList newList;
		if (!parseRepoList(body, newList))
			return false;
		repoList = std::move(newList);
		repoView.setCount(static_cast<int>(repoList.repos.size()));
		hasRepos = true;
		if (screen == Screen::Computers)
		{
			screen = Screen::Repos;
			// It can have been moved while it connected
			computers.select(computer.key, connection.route);
		}
		break;
	}
	case Screen::Files:
	{
		RepoStatus newStatus;
		if (!parseRepoStatus(body, newStatus))
			return false;
		// Other files can appear before the selected one
		const std::string selectedPath = getFile() ? getFile()->path : "";
		repoStatus = std::move(newStatus);
		getSelection().update(repoStatus.files, repoStatus.truncated);
		fileView.setCount(static_cast<int>(repoStatus.files.size()));
		for (int i = 0; i < fileView.count; i++)
			if (repoStatus.files[static_cast<size_t>(i)].path == selectedPath)
				fileView.move(i - fileView.selected);
		hasStatus = true;
		break;
	}
	case Screen::Diff:
	case Screen::HistoryDiff:
	{
		FileDiff newDiff;
		if (!parseFileDiff(body, newDiff))
			return false;
		// It is also the preview when the list comes back
		loadedDiff.setContent(std::move(newDiff), request.getEtag());
		preview.store(getPreviewKey(), loadedDiff.diff.version);
		scrollDiff(0.0f, 0.0f, DIFF_LINES);
		break;
	}
	case Screen::Commit:
	{
		CommitPreview preview;
		if (!parseCommitPreview(body, preview))
			return false;
		pending.branch = std::move(preview.branch);
		break;
	}
	case Screen::History:
	{
		HistoryPage page;
		if (!parseHistory(body, page))
			return false;
		history.replace(std::move(page));
		hasHistory = true;
		historySnapshot = repoStatus.snapshot;
		break;
	}
	case Screen::HistoryCommit:
	{
		CommitDetails newDetails;
		if (!parseCommitDetails(body, newDetails))
			return false;
		details = std::move(newDetails);
		detailsView.setCount(getCommitRows(details.files.size()));
		layoutDetails();
		break;
	}
	// It makes no requests
	case Screen::Pair:
		return false;
	}
	etag = request.getEtag();
	return true;
}

void App::fail(std::string message)
{
	stopRequest();
	// The diff on screen is not valid any more
	if (screen == Screen::Diff || screen == Screen::HistoryDiff)
		preview.reset();
	errorMessage = std::move(message);
	state = State::Failed;
	failureTitle = "Could not load";
	canRetry = true;
	// It takes the place of the review
	if (screen == Screen::Commit)
		gate.lock();
}

void App::send(const std::string& target, const std::string& etag, const std::string& body)
{
	computers.stopSearch();
	isClosedBySearch = false;
	request.start(connection, config.tailscaleKey, target, etag, body);
}

std::string App::getTarget() const
{
	switch (screen)
	{
	case Screen::Files:
		return statusTarget(getRepo().id);
	case Screen::Diff:
		// Only opened with a file selected, and the list doesn't change there
		return diffTarget(getRepo().id, getFile()->path);
	case Screen::Commit:
		return commitTarget(pending.repoId, pending.snapshot);
	case Screen::History:
		return historyTarget(getRepo().id);
	case Screen::HistoryCommit:
		// Only opened with a commit selected, and the list doesn't change there
		return commitDetailsTarget(getRepo().id, history.getSelected()->hash);
	case Screen::HistoryDiff:
		return getPreviewKey().target;
	default:
		return reposTarget();
	}
}

void App::goBack()
{
	// The connection and what was loaded stay, so that coming back is immediate
	if (screen == Screen::Repos)
	{
		if (state == State::Loading)
			return fail("Cancelled.");
		// A load that failed or was cancelled is not a computer that can't be reached
		if (state == State::Failed)
			forgetComputer();
		screen = Screen::Computers;
		return;
	}

	// The previous screen still has its content
	leaveScreen();
	switch (screen)
	{
	case Screen::Diff:
		screen = Screen::Files;
		scrollDiff(0.0f, 0.0f, PREVIEW_LINES);
		break;
	case Screen::Commit:
		screen = Screen::Files;
		break;
	case Screen::HistoryCommit:
		screen = Screen::History;
		break;
	case Screen::HistoryDiff:
		screen = Screen::HistoryCommit;
		scrollDiff(0.0f, 0.0f, PREVIEW_LINES);
		break;
	case Screen::Files:
	case Screen::History:
		screen = Screen::Repos;
		break;
	case Screen::Computers:
	case Screen::Repos:
	case Screen::Pair:
		break;
	}
}

void App::leaveScreen()
{
	stopScreenRequest();
	hasRefreshFailed = false;
	refreshFailures = 0;
	etag.clear();
	// What is shown next could have changed while it was not on screen
	nextRefreshTime = 0;
	state = State::Ready;
}

void App::updateList(ListView& list, const Input& input)
{
	if (list.count == 0)
		return;

	// With a preview, the circle pad is for it, and only the D-pad moves the list.
	// KEY_UP and the rest include both.
	const bool isPadFree = !hasPreview();
	if (input.repeated & (isPadFree ? KEY_UP : KEY_DUP))
		list.move(-1);
	if (input.repeated & (isPadFree ? KEY_DOWN : KEY_DDOWN))
		list.move(1);
	// In a repo, L and R change the tab
	u32 pageUp = isPadFree ? KEY_LEFT : KEY_DLEFT;
	u32 pageDown = isPadFree ? KEY_RIGHT : KEY_DRIGHT;
	if (screen == Screen::Repos)
	{
		pageUp |= KEY_L;
		pageDown |= KEY_R;
	}
	if (input.repeated & pageUp)
		list.move(-list.rows);
	if (input.repeated & pageDown)
		list.move(list.rows);
	restoreDiff();
	// Only over the diff of the selected file
	const std::string target = getPreviewKey().target;
	if (!isPadFree && preview.isLoaded(target) && !preview.hasFailed(target))
		scrollWithPad(input, PREVIEW_LINES);

	bool isOpened = input.down & KEY_A;
	if (input.down & KEY_TOUCH)
	{
		const bool isFileList = screen == Screen::Files;
		const ListHit hit = hitList(list, isFileList && hasBoxes(), static_cast<float>(input.touch.px),
			static_cast<float>(input.touch.py));
		switch (hit.part)
		{
		case ListPart::Header:
			getSelection().toggleAll(repoStatus.files);
			return;
		case ListPart::Box:
			return toggleFile(hit.index);
		case ListPart::Row:
			// The first touch selects a row, and the second one opens it
			isOpened = hit.index == list.selected;
			list.move(hit.index - list.selected);
			restoreDiff();
			break;
		case ListPart::Nothing:
			break;
		}
	}
	if (isOpened)
		openSelected();
}

void App::updateFileList(const Input& input)
{
	// Before anything that needs files: the commit may have left none
	if (input.down & KEY_Y && hasBoxes())
		return startCommit();
	if (input.down & KEY_SELECT && hasBoxes() && getFile())
		return toggleFile(fileView.selected);
	updateList(fileView, input);
}

void App::toggleFile(int index)
{
	const ChangedFile& file = repoStatus.files[static_cast<size_t>(index)];
	if (file.blocked)
		return showNotice({"Can't be committed", getBlockedText(*file.blocked), file.path, color::WARNING});
	getSelection().toggle(file);
}

const ChangedFile* App::getFile() const
{
	const size_t index = static_cast<size_t>(fileView.selected);
	return index < repoStatus.files.size() ? &repoStatus.files[index] : nullptr;
}

void App::openSelected()
{
	switch (screen)
	{
	case Screen::Computers:
		return openComputer();
	case Screen::Repos:
		screen = Screen::Files;
		fileView = {};
		// The header takes the place of a row
		if (hasBoxes())
			fileView.rows = ListView::VISIBLE_ROWS - 1;
		repoStatus = {};
		hasStatus = false;
		history = {};
		hasHistory = false;
		stashDiff();
		break;
	case Screen::Files:
		return openDiff();
	case Screen::HistoryCommit:
		// The message is not a file
		if (getFileIndex(detailsView.selected, details.files.size()))
			openDiff();
		return;
	case Screen::History:
		screen = Screen::HistoryCommit;
		details = {};
		detailsView = {};
		break;
	default:
		return;
	}
	load();
}

// With what the preview has, or the request that it is making, if they are of this file
void App::openDiff()
{
	const PreviewKey key = getPreviewKey();
	const bool isLoaded = preview.isLoaded(key.target);
	const bool isLoading = preview.isLoading(key.target);
	screen = screen == Screen::Files ? Screen::Diff : Screen::HistoryDiff;
	hasRefreshFailed = false;
	refreshFailures = 0;
	if (!isLoaded)
	{
		stashDiff();
		if (!isLoading)
			return load();
		// The preview on its way fills the screen
		task = Task::None;
		preview.cancel();
		state = State::Loading;
		etag.clear();
		return;
	}

	etag = loadedDiff.etag;
	scrollDiff(0.0f, 0.0f, DIFF_LINES);
	// A newer one on its way refreshes this one
	if (isLoading)
	{
		task = Task::Refresh;
		preview.cancel();
		return;
	}
	stopScreenRequest();
	scheduleRefresh(false, 0);
	if (!preview.isFresh(key))
		nextRefreshTime = 0;
}

void App::drawTop() const
{
	if (screen == Screen::Pair)
		return drawPairingTop();
	if (screen == Screen::Computers)
		return drawComputerDetails();
	if (state == State::Loading)
		return drawTopMessage("Loading...", color::ACCENT, getPhaseMessage(request.getPhase()));
	if (state == State::Failed)
		return drawTopMessage(failureTitle, color::ERROR, errorMessage);
	if (state != State::Ready || screen == Screen::Commit)
		return drawCommitTop();

	switch (screen)
	{
	case Screen::Computers:
	case Screen::Pair:
		break;
	case Screen::Repos:
		return drawRepoDetails();
	case Screen::Files:
		return repoStatus.files.empty() ? drawFileDetails() : drawPreview();
	case Screen::Diff:
	case Screen::HistoryDiff:
		return drawDiff();
	case Screen::History:
		return drawHistoryDetails();
	case Screen::HistoryCommit:
		return getFileIndex(detailsView.selected, details.files.size()) ? drawPreview() : drawCommitMessage();
	case Screen::Commit:
		break;
	}
}

void App::drawBottom() const
{
	if (screen == Screen::Pair)
		return drawPairingBottom();
	if (screen == Screen::Computers)
		return drawComputerList();
	if (state == State::Loading || state == State::Failed)
	{
		if (isRepoTab())
			drawTabs(screen == Screen::History ? Tab::History : Tab::Changes);
		else
			drawBar(computer.name);
		if (state == State::Loading)
			return drawFooterText(isRepoTab() ? "B Cancel   L/R Tab   START Exit" : "B Cancel   START Exit");
		if (isRepoTab())
			return drawFooterText(canRetry ? "X Retry   L/R Tab   B Back   START Exit" : "L/R Tab   B Back");
		if (screen == Screen::Repos)
			return drawFooterText("X Retry   B Back   START Exit");
		return drawFooterText(canRetry ? "X Retry   B Back   START Exit" : "B Back   START Exit");
	}
	if (state != State::Ready || screen == Screen::Commit)
		return drawCommitBottom();

	switch (screen)
	{
	case Screen::Computers:
	case Screen::Pair:
		break;
	case Screen::Repos:
		return drawRepoList();
	case Screen::Files:
		return drawFileList();
	case Screen::Diff:
	case Screen::HistoryDiff:
		return drawDiffDetails();
	case Screen::History:
		return drawHistoryList();
	case Screen::HistoryCommit:
		return drawCommitFiles();
	case Screen::Commit:
		break;
	}
}

void App::drawFooterText(std::string_view text, u32 textColor) const
{
	if (isExitArmed)
		return drawFooter("START again to exit. Unsent messages are lost", color::ERROR);
	drawFooter(text, textColor);
}

void App::drawFooterText(std::string_view text) const
{
	drawFooterText(text, color::MUTED);
}

void App::drawRepoDetails() const
{
	if (repoList.repos.empty())
		return drawTopMessage("No repos", color::ACCENT, "The server found no git repos in the folders of its config.");

	const float width = ui::TOP_WIDTH - 48.0f;
	const float y = ui::drawParagraph(getRepo().name, 24.0f, 60.0f, ui::TITLE, color::TEXT, width, 4);
	const float branchEnd = ui::drawParagraph(getBranchText(getRepo().branch), 24.0f, y + 8.0f, ui::BODY, color::MUTED,
		width, 2);
	// Only when others can be committed in: a device that can only read doesn't need it on each one
	if (repoList.canWrite && !hasBoxes())
		ui::drawText("Read only", 24.0f, branchEnd + 8.0f, ui::BODY, color::MUTED);
	if (repoList.truncated)
		ui::drawText("There are too many repos: some are not listed.", 24.0f, 210.0f, ui::BODY, color::WARNING);
}

// Only without changes: otherwise the top screen has the preview of one
void App::drawFileDetails() const
{
	const float width = ui::TOP_WIDTH - 48.0f;
	ui::drawTextCut(getRepo().name, 24.0f, 12.0f, ui::BODY, color::ACCENT, width, ui::Cut::Start);
	ui::drawTextCut(getBranchText(repoStatus.branch), 24.0f, 28.0f, ui::BODY, color::MUTED, width);
	drawTopMessage("No changes", color::ACCENT, "Everything is committed in this repo.");
}

void App::drawRepoList() const
{
	drawBar(computer.name, std::to_string(repoList.repos.size()) + (repoList.repos.size() == 1 ? " repo" : " repos"));
	drawList(repoView, LIST_Y, [this](size_t index, float y) {
		ui::drawTextCut(repoList.repos[index].name, MARGIN, y + 4.0f, ui::BODY, color::TEXT,
			ui::BOTTOM_WIDTH - 3.0f * MARGIN, ui::Cut::Start);
	});
	drawFooterText("A Open   B Computers   X Reload   L/R Page");
}

void App::drawFileList() const
{
	drawTabs(Tab::Changes, std::to_string(repoStatus.total));

	const bool hasHeader = hasBoxes() && !repoStatus.files.empty();
	const Selection& selection = findSelection();
	if (hasHeader)
	{
		const size_t checked = selection.countChecked(repoStatus.files);
		const size_t count = repoStatus.files.size();
		drawBox(LIST_Y, selection.getMark(repoStatus.files));
		ui::drawText(std::to_string(checked) + " of " + std::to_string(count) + (count == 1 ? " file" : " files")
			+ " checked", BOX_HIT_WIDTH + 2.0f, LIST_Y + 4.0f, ui::BODY, color::MUTED);
		ui::drawRect(MARGIN, LIST_Y + ROW_HEIGHT - 2.0f, ui::BOTTOM_WIDTH - 2.0f * MARGIN, 1.0f, color::BAR);
	}

	drawList(fileView, LIST_Y + (hasHeader ? ROW_HEIGHT : 0.0f), [this, &selection](size_t index, float y) {
		const ChangedFile& file = repoStatus.files[index];
		float x = MARGIN;
		if (hasBoxes())
		{
			drawBox(y, selection.isChecked(file) ? Mark::All : Mark::None, file.blocked.has_value());
			x = BOX_HIT_WIDTH + 2.0f;
		}
		drawFileRow(file, x, y);
	});

	if (hasRefreshFailed)
		drawFooterText("Can't update, trying again...   B Back", color::ERROR);
	else if (!hasBoxes())
		drawFooterText("A Open   B Back   X Reload   L/R Tab");
	else if (!kept.getUnresolved(getRef(getRepo().id)).empty())
		drawFooterText("A Open  SELECT Check  Y Check commit  L/R Tab");
	else
		drawFooterText("A Open  SELECT Check  Y Commit  L/R Tab  B Back");
}
