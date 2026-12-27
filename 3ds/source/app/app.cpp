#include "app.hpp"

#include "ui.hpp"
#include "widgets.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace {

namespace color = ui::color;

// A drifting pad would never be released, and would block every button
constexpr u32 CIRCLE_PAD_KEYS = KEY_CPAD_UP | KEY_CPAD_DOWN | KEY_CPAD_LEFT | KEY_CPAD_RIGHT;

constexpr char CONFIG_PATH[] = "sdmc:/3ds/gitaway/config.txt";
constexpr size_t MAX_CONFIG_BYTES = 4096;

// Counted from the end of the last one
constexpr uint64_t REFRESH_INTERVAL_MS = 5'000;
// On a slow network, it waits this many times what the last one took
constexpr uint64_t REFRESH_DURATION_FACTOR = 4;
// It must be less than the time that the connection stays open without use
constexpr uint64_t MAX_REFRESH_INTERVAL_MS = 60'000;
// Without Wi-Fi nothing is sent, and it comes back soon after opening the lid
constexpr uint64_t WIFI_RETRY_MS = 2'000;

// The grid of the diff, on the top screen
constexpr float CELL_WIDTH = 8.0f;
constexpr float LINE_HEIGHT = 15.0f;
constexpr float CODE_SCALE = 0.5f;
constexpr int VISIBLE_COLUMNS = 50;
constexpr int VISIBLE_LINES = 16;

constexpr int CIRCLE_MAX = 156;
constexpr int CIRCLE_DEAD_ZONE = 25;
constexpr float CIRCLE_LINES_PER_FRAME = 1.5f;
constexpr float CIRCLE_COLUMNS_PER_FRAME = 1.5f;

uint64_t getTimeMs()
{
	// Unlike the clock of the console, it can't be changed
	return svcGetSystemTick() / static_cast<uint64_t>(CPU_TICKS_PER_MSEC);
}

// From -1 to 1, and more precise near the center
float getCircleSpeed(int position)
{
	if (std::abs(position) < CIRCLE_DEAD_ZONE)
		return 0.0f;
	const float value = std::clamp(static_cast<float>(position) / CIRCLE_MAX, -1.0f, 1.0f);
	return value * std::abs(value);
}

const char* getHttpErrorMessage(HttpError error)
{
	switch (error)
	{
	case HttpError::Timeout:
		return "The PC was reached, but the response did not arrive in time. Try again in a moment.";
	case HttpError::ConnectionLost:
		return "The PC was reached, but the connection was closed. Check that the gitaway server is running.";
	case HttpError::ResponseTooLarge:
		return "The response is too large for this app (more than 512 KiB).";
	case HttpError::OutOfMemory:
		return "There is not enough memory for the response.";
	default:
		return "The response is not from a gitaway server. Check the port in config.txt.";
	}
}

const char* getConnectionErrorMessage(RequestError error, bool isTailscale)
{
	switch (error)
	{
	case RequestError::NoWifi:
		return "There is no Wi-Fi connection. Turn it on, or check it in System Settings.";
	case RequestError::TailscaleUnreachable:
		return "Can't reach Tailscale. Check that this Wi-Fi has Internet access, and that it does not need a "
			"web page to log in.";
	case RequestError::TailscaleNotJoined:
		return "This console is not in your Tailscale network, or it was removed. Add \"tailscale_key\" to "
			"config.txt, as the README explains.";
	case RequestError::PcNotFound:
		return "The PC is not in your Tailscale network, or its rules don't let this console reach it. Check "
			"\"server\" in config.txt.";
	case RequestError::PcTimeout:
		return isTailscale ? "The PC does not answer. Check that it is on, not sleeping, and connected to Tailscale."
			: "The PC does not answer. Check that it is on and in the same Wi-Fi, and that its firewall allows the port.";
	case RequestError::PcRefused:
		return isTailscale ? "The PC is on, but it did not accept the connection. Check \"tailscale serve\" on the PC, "
				"and the port in config.txt."
			: "Can't connect to the PC. Check that the server is running on its Wi-Fi address, and \"server\" in "
				"config.txt.";
	default:
		return "The console could not start the network. Close the app and open it again.";
	}
}

std::string getStatusMessage(int status, const std::string& serverMessage, bool isDiff, bool isHistory = false)
{
	// There are several things that can be missing, and the server says which one
	if (isHistory && status == 404 && !serverMessage.empty())
		return serverMessage + ".";

	switch (status)
	{
	// The server explains why it refuses
	case 403:
	case 409:
		if (!serverMessage.empty())
			return serverMessage;
		break;
	case 401:
		return "The server rejected the key. Check \"key\" in config.txt, and that the server was restarted "
			"after adding the device.";
	case 404:
		return isDiff ? "The file has no changes any more. Go back to the list."
			: "The repo was not found. Go back and reload the list.";
	case 504:
		return "Git took too long on the PC. Try again in a moment.";
	default:
		break;
	}
	return "The server answered with error " + std::to_string(status)
		+ (serverMessage.empty() ? "." : ": " + serverMessage);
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

// Why a file can't be checked. The status only has the code.
const char* getBlockedText(const std::string& code)
{
	if (code == "conflicts")
		return "It has merge conflicts. Solve them on the PC first.";
	if (code == "not-supported")
		return "The console can't commit this kind of change, such as a repo inside this one or a name that is not "
			"UTF-8. Commit it on the PC.";
	if (code == "only-copy")
		return "Git keeps the only copy of this file, which is not on the disk. Restore it on the PC first.";
	if (code == "filtered-file")
		return "It uses a git filter, as Git LFS does. Commit it on the PC.";
	return "It can't be committed from the console. Commit it on the PC.";
}

std::string getBranchText(const std::optional<std::string>& branch)
{
	return branch ? "Branch: " + *branch : "No branch (detached HEAD)";
}

} // namespace

void App::update(const Input& input)
{
	// A press on the frame where a list arrives was meant for what was drawn before
	bool isListNew = false;
	if (state == State::Loading && request.isFinished())
	{
		finishLoad();
		isListNew = isRepoTab() || screen == Screen::HistoryCommit;
	}
	if (needsKeyboard)
		return editMessage();
	if (state == State::Writing && request.isFinished())
		finishWrite();
	if (state == State::Checking && request.isFinished())
		finishCheck();
	if (isRefreshing && request.isFinished())
	{
		const std::string shownEtag = etag;
		finishRefresh();
		isListNew = etag != shownEtag;
	}
	if (isLoadingMore && request.isFinished())
		finishLoadMore();
	if (state == State::Ready && screen == Screen::History && !isLoadingMore && moreError.empty()
		&& history.needsMore())
		startLoadMore();
	// Not in the list of repos, because the server has to search all its folders.
	// Not in the review, which keeps what it opened with.
	if (state == State::Ready && (screen == Screen::Files || screen == Screen::Diff) && !isRefreshing
		&& getTimeMs() >= nextRefreshTime)
		startRefresh();

	// After the results, so that a press on the same frame doesn't reach what they show
	if (gate.isBlocked((input.held & ~CIRCLE_PAD_KEYS) != 0))
		return;
	if (isListNew)
		return;
	if (input.down & KEY_START)
		return pressStart();
	if (input.down)
		isExitArmed = false;
	if (state != State::Loading && state != State::Failed && state != State::Ready)
		return updateWrite(input);

	if (isRepoTab() && updateTabs(input))
		return;
	if (input.down & KEY_B)
		return goBack();
	if (state == State::Loading)
		return;
	if (input.down & KEY_X)
	{
		// The review doesn't reload, and a refused commit would be refused again
		if (screen != Screen::Commit || (state == State::Failed && canRetry))
			load();
		return;
	}
	if (state == State::Failed)
		return;

	switch (screen)
	{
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
	const bool hasDraft = std::any_of(drafts.begin(), drafts.end(), [](const auto& draft) { return !draft.second.empty(); });
	const bool isWriting = state == State::Writing || state == State::Checking;
	isExiting = isExitArmed || !(hasDraft || isWriting || !unresolvedCommits.empty());
	isExitArmed = true;
}

void App::stopRequest()
{
	request.cancel();
	isRefreshing = false;
	isLoadingMore = false;
}

void App::load()
{
	stopRequest();
	moreError.clear();
	state = State::Loading;
	etag.clear();

	// Only here, so that a repo from one server is never asked to another one
	if (screen == Screen::Repos && !readConfig())
		return;
	request.start(config, getTarget(), "");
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
	isRefreshing = true;
	request.start(config, getTarget(), etag);
}

void App::finishRefresh()
{
	const RequestError error = request.getError();
	const int status = request.getStatus();
	const uint64_t durationMs = request.getDurationMs();
	isRefreshing = false;

	// The content is not valid any more, as when the file was committed
	if (status >= 400 && status < 500)
		return fail(getStatusMessage(status, parseErrorMessage(request.getBody()), screen == Screen::Diff));

	const bool isUpdated = status == 304 || (status == 200 && parseResponse());
	request.cancel();
	scheduleRefresh(!isUpdated, durationMs);
	if (error == RequestError::NoWifi)
		nextRefreshTime = getTimeMs() + WIFI_RETRY_MS;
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
	const char* message = error == RequestError::Http ? getHttpErrorMessage(request.getHttpError())
		: getConnectionErrorMessage(error, isTailscaleAddress(config.address));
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
	case Screen::Repos:
	{
		RepoList newList;
		if (!parseRepoList(body, newList))
			return false;
		repoList = std::move(newList);
		repoView.setCount(static_cast<int>(repoList.repos.size()));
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
		diff = std::move(newDiff);
		patch.set(std::move(diff.patch).value_or(""));
		diff.patch.reset();
		scrollDiff(0.0f, 0.0f);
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
		detailsView.setCount(static_cast<int>(details.files.size()));
		layoutDetails();
		break;
	}
	}
	etag = request.getEtag();
	return true;
}

void App::fail(std::string message)
{
	stopRequest();
	errorMessage = std::move(message);
	state = State::Failed;
	failureTitle = "Could not load";
	canRetry = true;
	// It takes the place of the review
	if (screen == Screen::Commit)
		gate.lock();
}

bool App::readConfig()
{
	FILE* file = fopen(CONFIG_PATH, "rb");
	if (!file)
	{
		fail("The file /3ds/gitaway/config.txt was not found on the SD card. The README explains how to create it.");
		return false;
	}
	char text[MAX_CONFIG_BYTES];
	const size_t size = fread(text, 1, sizeof(text), file);
	fclose(file);

	const char* problem = size == sizeof(text) ? "It is too big." : parseConfig({text, size}, config);
	if (problem)
		fail(std::string("There is a mistake in /3ds/gitaway/config.txt. ") + problem);
	return !problem;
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
		return historyDiffTarget(getRepo().id, details.info.hash,
			details.files[static_cast<size_t>(detailsView.selected)].path);
	default:
		return reposTarget();
	}
}

void App::goBack()
{
	if (screen == Screen::Repos)
	{
		if (state == State::Loading)
			fail("Cancelled.");
		return;
	}

	// The previous screen still has its content
	stopRequest();
	hasRefreshFailed = false;
	refreshFailures = 0;
	etag.clear();
	// It could have changed while it was not on screen
	nextRefreshTime = 0;
	state = State::Ready;
	switch (screen)
	{
	case Screen::Diff:
		screen = Screen::Files;
		patch.clear();
		break;
	case Screen::Commit:
		screen = Screen::Files;
		break;
	case Screen::HistoryCommit:
		screen = Screen::History;
		break;
	case Screen::HistoryDiff:
		screen = Screen::HistoryCommit;
		patch.clear();
		break;
	case Screen::Repos:
	case Screen::Files:
	case Screen::History:
		screen = Screen::Repos;
		break;
	}
}

void App::updateList(ListView& list, const Input& input)
{
	if (list.count == 0)
		return;

	if (input.repeated & KEY_UP)
		list.move(-1);
	if (input.repeated & KEY_DOWN)
		list.move(1);
	// In a repo, L and R change the tab
	const bool isRepoList = screen == Screen::Repos;
	if (input.repeated & (isRepoList ? KEY_L | KEY_LEFT : KEY_LEFT))
		list.move(-list.rows);
	if (input.repeated & (isRepoList ? KEY_R | KEY_RIGHT : KEY_RIGHT))
		list.move(list.rows);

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

const Selection& App::findSelection() const
{
	static const Selection NEW;
	const auto found = selections.find(getRepo().id);
	return found == selections.end() ? NEW : found->second;
}

void App::openSelected()
{
	switch (screen)
	{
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
		break;
	case Screen::Files:
	case Screen::HistoryCommit:
		screen = screen == Screen::Files ? Screen::Diff : Screen::HistoryDiff;
		topLine = 0.0f;
		leftColumn = 0.0f;
		break;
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

void App::updateDiff(const Input& input)
{
	float lines = -getCircleSpeed(input.circle.dy) * CIRCLE_LINES_PER_FRAME;
	float columns = getCircleSpeed(input.circle.dx) * CIRCLE_COLUMNS_PER_FRAME;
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
		lines -= VISIBLE_LINES - 1;
	if (input.repeated & KEY_R)
		lines += VISIBLE_LINES - 1;
	scrollDiff(lines, columns);
}

void App::scrollDiff(float lines, float columns)
{
	const int maxLine = std::max(patch.getLineCount() - VISIBLE_LINES, 0);
	const int maxColumn = std::max(patch.getColumnCount() - VISIBLE_COLUMNS, 0);
	topLine = std::clamp(topLine + lines, 0.0f, static_cast<float>(maxLine));
	leftColumn = std::clamp(leftColumn + columns, 0.0f, static_cast<float>(maxColumn));
}

void App::drawTop() const
{
	if (state == State::Loading)
		return drawTopMessage("Loading...", color::ACCENT, getPhaseMessage(request.getPhase()));
	if (state == State::Failed)
		return drawTopMessage(failureTitle, color::ERROR, errorMessage);
	if (state != State::Ready || screen == Screen::Commit)
		return drawCommitTop();

	switch (screen)
	{
	case Screen::Repos:
		return drawRepoDetails();
	case Screen::Files:
		return drawFileDetails();
	case Screen::Diff:
	case Screen::HistoryDiff:
		return drawPatch();
	case Screen::History:
		return drawHistoryDetails();
	case Screen::HistoryCommit:
		return drawCommitMessage();
	case Screen::Commit:
		break;
	}
}

void App::drawBottom() const
{
	if (state == State::Loading || state == State::Failed)
	{
		if (isRepoTab())
			drawTabs(screen == Screen::History ? Tab::History : Tab::Changes);
		else
			drawBar("gitaway");
		if (state == State::Loading)
			return drawFooterText(isRepoTab() ? "B Cancel   L/R Tab   START Exit" : "B Cancel   START Exit");
		if (isRepoTab())
			return drawFooterText(canRetry ? "X Retry   L/R Tab   B Back   START Exit" : "L/R Tab   B Back");
		if (screen == Screen::Repos)
			return drawFooterText("X Retry   START Exit");
		return drawFooterText(canRetry ? "X Retry   B Back   START Exit" : "B Back   START Exit");
	}
	if (state != State::Ready || screen == Screen::Commit)
		return drawCommitBottom();

	switch (screen)
	{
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
	ui::drawParagraph(getBranchText(getRepo().branch), 24.0f, y + 8.0f, ui::BODY, color::MUTED, width, 2);
	if (repoList.truncated)
		ui::drawText("There are too many repos: some are not listed.", 24.0f, 210.0f, ui::BODY, color::WARNING);
}

void App::drawFileDetails() const
{
	const float width = ui::TOP_WIDTH - 48.0f;
	ui::drawTextCut(getRepo().name, 24.0f, 12.0f, ui::BODY, color::ACCENT, width, ui::Cut::Start);
	ui::drawTextCut(getBranchText(repoStatus.branch), 24.0f, 28.0f, ui::BODY, color::MUTED, width);
	if (repoStatus.files.empty())
		return drawTopMessage("No changes", color::ACCENT, "Everything is committed in this repo.");

	const ChangedFile& file = *getFile();
	float y = ui::drawParagraph(file.path, 24.0f, 60.0f, ui::BODY, color::TEXT, width, 5) + 4.0f;
	if (file.oldPath)
		y = ui::drawParagraph("Before: " + *file.oldPath, 24.0f, y, ui::BODY, color::MUTED, width, 2) + 4.0f;
	ui::drawText(std::string("Change: ") + getStateName(file.status), 24.0f, y, ui::BODY, getStateColor(file.status));

	if (repoStatus.truncated)
	{
		const std::string text = "Too many changes: only " + std::to_string(repoStatus.files.size()) + " of "
			+ std::to_string(repoStatus.total) + " files are listed.";
		ui::drawText(text, 24.0f, 214.0f, ui::BODY, color::WARNING);
	}
}

void App::drawPatch() const
{
	if (patch.getLineCount() == 0)
		return drawTopMessage("Nothing to show", color::ACCENT, getEmptyDiffMessage(diff));

	const int firstLine = static_cast<int>(topLine);
	const int firstColumn = static_cast<int>(leftColumn);
	const int endLine = std::min(firstLine + VISIBLE_LINES, patch.getLineCount());
	const int endColumn = firstColumn + VISIBLE_COLUMNS;

	for (int i = firstLine; i < endLine; i++)
	{
		const float y = static_cast<float>(i - firstLine) * LINE_HEIGHT;
		u32 textColor = color::TEXT;
		u32 background = color::BACKGROUND;
		switch (patch.getType(i))
		{
		case PatchLineType::Added:
			textColor = color::ADDED;
			background = color::ADDED_BACKGROUND;
			break;
		case PatchLineType::Removed:
			textColor = color::REMOVED;
			background = color::REMOVED_BACKGROUND;
			break;
		case PatchLineType::Hunk:
			textColor = color::ACCENT;
			background = color::HUNK_BACKGROUND;
			break;
		case PatchLineType::Note:
			textColor = color::MUTED;
			break;
		case PatchLineType::Context:
			break;
		}
		if (background != color::BACKGROUND)
			ui::drawRect(0.0f, y, ui::TOP_WIDTH, LINE_HEIGHT, background);

		CellReader reader(patch.getLine(i));
		Cell cell;
		while (reader.next(cell) && cell.column < endColumn)
		{
			if (cell.column < firstColumn)
				continue;
			const float x = static_cast<float>(cell.column - firstColumn) * CELL_WIDTH;
			ui::drawCell(cell.character, x, y, CELL_WIDTH * static_cast<float>(cell.width), CODE_SCALE, textColor);
		}
	}
	drawScrollBar(ui::TOP_WIDTH - 3.0f, 0.0f, ui::SCREEN_HEIGHT, topLine, VISIBLE_LINES, patch.getLineCount());
}

void App::drawRepoList() const
{
	drawBar("Repos", std::to_string(repoList.repos.size()));
	drawList(repoView, LIST_Y, [this](size_t index, float y) {
		ui::drawTextCut(repoList.repos[index].name, MARGIN, y + 4.0f, ui::BODY, color::TEXT,
			ui::BOTTOM_WIDTH - 3.0f * MARGIN, ui::Cut::Start);
	});
	drawFooterText("A Open   X Reload   L/R Page   START Exit");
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
		const float stateX = ui::BOTTOM_WIDTH - 28.0f;
		float x = MARGIN;
		if (hasBoxes())
		{
			drawBox(y, selection.isChecked(file) ? Mark::All : Mark::None, file.blocked.has_value());
			x = BOX_HIT_WIDTH + 2.0f;
		}
		ui::drawTextCut(file.path, x, y + 4.0f, ui::BODY, color::TEXT, stateX - MARGIN - x, ui::Cut::Start);
		ui::drawText(getStateLetter(file.status), stateX, y + 4.0f, ui::BODY, getStateColor(file.status));
	});

	if (hasRefreshFailed)
		drawFooterText("Can't update, trying again...   B Back", color::ERROR);
	else if (!hasBoxes())
		drawFooterText("A Open   B Back   X Reload   L/R Tab");
	else if (unresolvedCommits.contains(getRepo().id))
		drawFooterText("A Open  SELECT Check  Y Check commit  L/R Tab");
	else
		drawFooterText("A Open  SELECT Check  Y Commit  L/R Tab  B Back");
}

void App::drawDiffDetails() const
{
	const float width = ui::BOTTOM_WIDTH - 2.0f * MARGIN;
	drawBar(getRepo().name);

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
		const int firstLine = static_cast<int>(topLine);
		const int firstColumn = static_cast<int>(leftColumn);
		const int columnCount = patch.getColumnCount();
		const std::string position = "Lines " + std::to_string(firstLine + 1) + "-"
			+ std::to_string(std::min(firstLine + VISIBLE_LINES, lineCount)) + " of " + std::to_string(lineCount)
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
