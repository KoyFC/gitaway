#include "app.hpp"

#include "ui.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace {

namespace color = ui::color;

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

constexpr float MARGIN = 10.0f;
constexpr float BAR_HEIGHT = 24.0f;
constexpr float ROW_HEIGHT = 26.0f;
constexpr float FOOTER_Y = 218.0f;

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

const char* getPhaseMessage(RequestWorker::Phase phase)
{
	switch (phase)
	{
	case RequestWorker::Phase::Joining:
		return "Joining your Tailscale network...";
	case RequestWorker::Phase::Connecting:
		return "Connecting to the PC...";
	default:
		return "";
	}
}

std::string getStatusMessage(int status, const std::string& serverMessage, bool isDiff)
{
	switch (status)
	{
	case 401:
		return "The server rejected the key. Check \"key\" in config.txt, and that the server was restarted "
			"after adding the device.";
	case 404:
		return isDiff ? "The file has no changes on this side any more. Go back to the list."
			: "The repo was not found. Go back and reload the list.";
	case 504:
		return "Git took too long on the PC. Try again in a moment.";
	default:
		return "The server answered with error " + std::to_string(status)
			+ (serverMessage.empty() ? "." : ": " + serverMessage);
	}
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

std::string getBranchText(const std::optional<std::string>& branch)
{
	return branch ? "Branch: " + *branch : "No branch (detached HEAD)";
}

void drawBar(std::string_view title, std::string_view note = {})
{
	ui::drawRect(0.0f, 0.0f, ui::BOTTOM_WIDTH, BAR_HEIGHT, color::BAR);
	const float noteWidth = ui::measureText(note, ui::SMALL);
	ui::drawText(note, ui::BOTTOM_WIDTH - MARGIN - noteWidth, 6.0f, ui::SMALL, color::MUTED);
	ui::drawTextCut(title, MARGIN, 4.0f, ui::BODY, color::ACCENT, ui::BOTTOM_WIDTH - 3.0f * MARGIN - noteWidth, ui::Cut::Start);
}

void drawFooter(std::string_view text, bool hasRefreshFailed = false)
{
	ui::drawRect(0.0f, FOOTER_Y, ui::BOTTOM_WIDTH, ui::SCREEN_HEIGHT - FOOTER_Y, color::BAR);
	if (hasRefreshFailed)
		ui::drawText("Can't update, trying again...   B Back", MARGIN, FOOTER_Y + 4.0f, ui::SMALL, color::ERROR);
	else
		ui::drawText(text, MARGIN, FOOTER_Y + 4.0f, ui::SMALL, color::MUTED);
}

void drawScrollBar(float x, float y, float height, float position, int visible, int count)
{
	if (count <= visible)
		return;
	const float size = std::max(height * static_cast<float>(visible) / static_cast<float>(count), 8.0f);
	const float offset = (height - size) * position / static_cast<float>(count - visible);
	ui::drawRect(x, y + offset, 3.0f, size, color::MUTED);
}

// Draws the background and the scroll bar. drawRow gets the index and the y of each row.
template <typename DrawRow>
void drawList(const ListView& list, DrawRow drawRow)
{
	const int end = std::min(list.top + ListView::VISIBLE_ROWS, list.count);
	for (int i = list.top; i < end; i++)
	{
		const float y = BAR_HEIGHT + 4.0f + static_cast<float>(i - list.top) * ROW_HEIGHT;
		if (i == list.selected)
			ui::drawRect(4.0f, y, ui::BOTTOM_WIDTH - 12.0f, ROW_HEIGHT - 2.0f, color::SELECTED);
		drawRow(static_cast<size_t>(i), y);
	}
	drawScrollBar(ui::BOTTOM_WIDTH - 5.0f, BAR_HEIGHT + 4.0f, ROW_HEIGHT * ListView::VISIBLE_ROWS,
		static_cast<float>(list.top), ListView::VISIBLE_ROWS, list.count);
}

void drawTopMessage(std::string_view title, u32 titleColor, std::string_view text)
{
	ui::drawText(title, 24.0f, 70.0f, ui::TITLE, titleColor);
	ui::drawParagraph(text, 24.0f, 98.0f, ui::BODY, color::TEXT, ui::TOP_WIDTH - 48.0f, 7);
}

} // namespace

void App::update(const Input& input)
{
	if (state == State::Loading && request.isFinished())
		finishLoad();
	if (isRefreshing && request.isFinished())
		finishRefresh();
	// Not in the list of repos, because the server has to search all its folders
	if (state == State::Ready && screen != Screen::Repos && !isRefreshing && getTimeMs() >= nextRefreshTime)
		startRefresh();

	if (input.down & KEY_B)
		return goBack();
	if (state == State::Loading)
		return;
	if (input.down & KEY_X)
		return load();
	if (state == State::Failed)
		return;

	switch (screen)
	{
	case Screen::Repos:
		return updateList(repoView, input);
	case Screen::Files:
		return updateList(fileView, input);
	case Screen::Diff:
		return updateDiff(input);
	}
}

void App::load()
{
	request.cancel();
	isRefreshing = false;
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
		return fail(getStatusMessage(status, parseErrorMessage(request.getBody()), screen == Screen::Diff));
	if (!parseResponse())
		return fail("The response could not be read. The app and the server may be different versions.");

	const uint64_t durationMs = request.getDurationMs();
	request.cancel();
	state = State::Ready;
	scheduleRefresh(false, durationMs);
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
		const std::string selectedPath = repoStatus.files.empty() ? "" : getFile().path;
		repoStatus = std::move(newStatus);
		fileView.setCount(static_cast<int>(repoStatus.files.size()));
		for (int i = 0; i < fileView.count; i++)
			if (repoStatus.files[static_cast<size_t>(i)].path == selectedPath)
				fileView.move(i - fileView.selected);
		break;
	}
	case Screen::Diff:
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
	}
	etag = request.getEtag();
	return true;
}

void App::fail(std::string message)
{
	request.cancel();
	isRefreshing = false;
	errorMessage = std::move(message);
	state = State::Failed;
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
		return diffTarget(getRepo().id, getFile().path, isStagedSide);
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
	request.cancel();
	isRefreshing = false;
	hasRefreshFailed = false;
	refreshFailures = 0;
	etag.clear();
	// It could have changed while it was not on screen
	nextRefreshTime = 0;
	state = State::Ready;
	if (screen == Screen::Diff)
	{
		screen = Screen::Files;
		patch.clear();
	}
	else
	{
		screen = Screen::Repos;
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
	if (input.repeated & (KEY_L | KEY_LEFT))
		list.move(-ListView::VISIBLE_ROWS);
	if (input.repeated & (KEY_R | KEY_RIGHT))
		list.move(ListView::VISIBLE_ROWS);

	bool isOpened = input.down & KEY_A;
	if (input.down & KEY_TOUCH)
	{
		// The first touch selects a row, and the second one opens it
		const float y = static_cast<float>(input.touch.py) - BAR_HEIGHT - 4.0f;
		const int row = static_cast<int>(std::floor(y / ROW_HEIGHT));
		const int index = list.top + row;
		if (row >= 0 && row < ListView::VISIBLE_ROWS && index < list.count)
		{
			isOpened = index == list.selected;
			list.move(index - list.selected);
		}
	}
	if (isOpened)
		openSelected();
}

void App::openSelected()
{
	if (screen == Screen::Repos)
	{
		screen = Screen::Files;
		fileView = {};
		repoStatus = {};
	}
	else
	{
		screen = Screen::Diff;
		isStagedSide = !getFile().unstaged;
		topLine = 0.0f;
		leftColumn = 0.0f;
	}
	load();
}

void App::updateDiff(const Input& input)
{
	const ChangedFile& file = getFile();
	if ((input.down & KEY_Y) && file.staged && file.unstaged)
	{
		isStagedSide = !isStagedSide;
		topLine = 0.0f;
		leftColumn = 0.0f;
		return load();
	}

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
		return drawTopMessage("Could not load", color::ERROR, errorMessage);

	switch (screen)
	{
	case Screen::Repos:
		return drawRepoDetails();
	case Screen::Files:
		return drawFileDetails();
	case Screen::Diff:
		return drawPatch();
	}
}

void App::drawBottom() const
{
	if (state != State::Ready)
	{
		drawBar("gitaway");
		if (state == State::Failed)
			return drawFooter(screen == Screen::Repos ? "X Retry   START Exit" : "X Retry   B Back   START Exit");
		return drawFooter("B Cancel   START Exit");
	}

	switch (screen)
	{
	case Screen::Repos:
		return drawRepoList();
	case Screen::Files:
		return drawFileList();
	case Screen::Diff:
		return drawDiffDetails();
	}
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

	const ChangedFile& file = getFile();
	float y = ui::drawParagraph(file.path, 24.0f, 60.0f, ui::BODY, color::TEXT, width, 5) + 4.0f;
	if (file.oldPath)
		y = ui::drawParagraph("Before: " + *file.oldPath, 24.0f, y, ui::BODY, color::MUTED, width, 2) + 4.0f;
	if (file.staged)
	{
		ui::drawText(std::string("Staged: ") + getStateName(*file.staged), 24.0f, y, ui::BODY, color::STAGED);
		y += 16.0f;
	}
	if (file.unstaged)
		ui::drawText(std::string("Not staged: ") + getStateName(*file.unstaged), 24.0f, y, ui::BODY, color::UNSTAGED);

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
	drawList(repoView, [this](size_t index, float y) {
		ui::drawTextCut(repoList.repos[index].name, MARGIN, y + 4.0f, ui::BODY, color::TEXT,
			ui::BOTTOM_WIDTH - 3.0f * MARGIN, ui::Cut::Start);
	});
	drawFooter("A Open   X Reload   L/R Page   START Exit");
}

void App::drawFileList() const
{
	drawBar(getRepo().name, std::to_string(repoStatus.total) + (repoStatus.total == 1 ? " file" : " files"));
	drawList(fileView, [this](size_t index, float y) {
		const ChangedFile& file = repoStatus.files[index];
		const float stagedX = ui::BOTTOM_WIDTH - 46.0f;
		const float unstagedX = ui::BOTTOM_WIDTH - 28.0f;
		ui::drawTextCut(file.path, MARGIN, y + 4.0f, ui::BODY, color::TEXT, stagedX - 2.0f * MARGIN, ui::Cut::Start);
		if (file.staged)
			ui::drawText(getStateLetter(*file.staged), stagedX, y + 4.0f, ui::BODY, color::STAGED);
		if (file.unstaged)
			ui::drawText(getStateLetter(*file.unstaged), unstagedX, y + 4.0f, ui::BODY, color::UNSTAGED);
	});
	drawFooter("A Open   B Back   X Reload   L/R Page", hasRefreshFailed);
}

void App::drawDiffDetails() const
{
	const ChangedFile& file = getFile();
	const float width = ui::BOTTOM_WIDTH - 2.0f * MARGIN;
	drawBar(getRepo().name);

	float y = ui::drawParagraph(diff.path, MARGIN, 32.0f, ui::BODY, color::TEXT, width, 3) + 2.0f;
	if (diff.oldPath)
		y = ui::drawParagraph("Before: " + *diff.oldPath, MARGIN, y, ui::SMALL, color::MUTED, width, 2) + 2.0f;

	const std::string side = std::string(isStagedSide ? "Staged: " : "Not staged: ") + getStateName(diff.status);
	ui::drawText(side, MARGIN, y, ui::BODY, isStagedSide ? color::STAGED : color::UNSTAGED);
	y += 16.0f;
	if (file.staged && file.unstaged)
		ui::drawText(isStagedSide ? "Y  See what is not staged" : "Y  See what is staged", MARGIN, y, ui::BODY, color::ACCENT);

	if (diff.truncated)
		ui::drawParagraph("Incomplete: the end of the diff, or of some long lines, is missing.", MARGIN, 144.0f,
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
	drawFooter("Pad Scroll   L/R Page   B Back   X Reload", hasRefreshFailed);
}
