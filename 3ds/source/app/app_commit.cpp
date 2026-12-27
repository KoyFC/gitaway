#include "app.hpp"

#include "keyboard.hpp"
#include "ui.hpp"
#include "widgets.hpp"
#include "write_outcome.hpp"

#include <algorithm>
#include <cstdio>

// Committing: the review, sending it, and finding out what happened

namespace {

namespace color = ui::color;

constexpr size_t OPERATION_BYTES = 16;

// Where the message goes in the review, on the top screen
constexpr float MESSAGE_Y = 52.0f;
constexpr float MESSAGE_WIDTH = ui::TOP_WIDTH - 48.0f;
constexpr float MESSAGE_HEIGHT = ui::SCREEN_HEIGHT - MESSAGE_Y - 4.0f;
// The same space between lines as in the paragraphs
constexpr float LINE_FACTOR = 30.0f;

std::string getCommitText(size_t files, const std::string& branch)
{
	return "Commit " + std::to_string(files) + (files == 1 ? " file to " : " files to ") + branch;
}

} // namespace

const std::string& App::getDraft() const
{
	static const std::string NONE;
	const auto found = drafts.find(pending.repoId);
	return found == drafts.end() ? NONE : found->second;
}

void App::startCommit()
{
	pending = {};
	pending.repoId = getRepo().id;
	pending.repoName = getRepo().name;
	if (unresolvedCommits.contains(pending.repoId))
		return startCheck();

	// Fixed here, from what is on screen
	pending.snapshot = repoStatus.snapshot;
	pending.versions = getSelection().getCheckedVersions(repoStatus.files);
	pending.isListCut = repoStatus.truncated;
	if (pending.versions.empty())
		return showNotice({"Nothing to commit", "Check the files that you want to commit.", "", color::ACCENT});

	// Before writing the message, the server says if the repo allows a commit
	screen = Screen::Commit;
	load();
}

void App::openReview()
{
	if (getDraft().empty())
	{
		needsKeyboard = true;
		return;
	}
	review = layoutMessage(getDraft(), MESSAGE_WIDTH,
		static_cast<size_t>(MESSAGE_HEIGHT / (LINE_FACTOR * ui::BODY)),
		static_cast<size_t>(MESSAGE_HEIGHT / (LINE_FACTOR * ui::SMALL)),
		[](std::string_view text, bool isSmall) { return ui::measureText(text, isSmall ? ui::SMALL : ui::BODY); },
		getTitleIndent(getDraft(), MESSAGE_WIDTH));
	state = State::Ready;
	gate.lock();
}

void App::editMessage()
{
	needsKeyboard = false;
	const std::optional<std::string> message = askCommitMessage(getDraft());
	if (message)
		drafts[pending.repoId] = *message;
	// The buttons that closed the keyboard can still be held
	gate.lock();
	if (getDraft().empty())
		return goBack();
	openReview();
}

void App::sendCommit()
{
	u8 bytes[OPERATION_BYTES];
	if (R_FAILED(sslcGenerateRandomData(bytes, sizeof(bytes))))
		return showNotice({"Not committed", "The console could not create an id for the commit. Nothing was sent.", "",
			color::ERROR});
	std::string operation;
	for (const u8 byte : bytes)
	{
		char text[3];
		snprintf(text, sizeof(text), "%02x", byte);
		operation += text;
	}

	// Before sending, so that there is no commit that can't be asked about
	unresolvedCommits[pending.repoId] = operation;
	// A commit never waits for anything
	stopRequest();
	state = State::Writing;
	request.start(config, COMMIT_POST_TARGET, "",
		commitBody(pending.repoId, pending.snapshot, pending.versions, getDraft(), operation));
}

void App::finishWrite()
{
	const int status = request.getStatus();
	switch (getWriteOutcome(request.getError() == RequestError::None, request.wasSent(), status))
	{
	case WriteOutcome::Done:
	{
		std::optional<std::string> hash;
		if (parseCommitHash(request.getBody(), hash) && hash)
			return commitDone(*hash);
		return startCheck();
	}
	case WriteOutcome::Rejected:
		return commitFailed(getRefusalMessage());
	case WriteOutcome::NotSent:
		return commitFailed(getRequestErrorMessage());
	case WriteOutcome::Unknown:
		return startCheck();
	}
}

// Stops the commit if it has not been made, and tells if it was
void App::startCheck()
{
	stopRequest();
	state = State::Checking;
	request.start(config, CANCEL_TARGET, "", cancelBody(pending.repoId, unresolvedCommits[pending.repoId]));
	gate.lock();
}

void App::finishCheck()
{
	if (request.getError() != RequestError::None)
		return showUnknown(getRequestErrorMessage());
	const int status = request.getStatus();
	// A refusal doesn't tell what happened to the commit
	if (status < 200 || status >= 300)
		return showUnknown(getRefusalMessage());

	std::optional<std::string> hash;
	if (!parseCommitHash(request.getBody(), hash))
		return showUnknown("The response could not be read.");
	if (hash)
		return commitDone(*hash);
	commitFailed("The commit was not made.");
}

void App::showUnknown(std::string reason)
{
	request.cancel();
	unknownReason = std::move(reason);
	state = State::Unknown;
	gate.lock();
}

void App::commitDone(const std::string& hash)
{
	unresolvedCommits.erase(pending.repoId);
	drafts.erase(pending.repoId);
	// They are of changes that can be committed now, and would show again for a moment
	diffCache.clear();
	preview.reset();
	showNotice({"Commit created", "Commit " + hash + " in " + pending.repoName + ".", "", color::STAGED, true});
}

void App::commitFailed(std::string reason)
{
	unresolvedCommits.erase(pending.repoId);
	showNotice({"Not committed", std::move(reason), "Your message is kept.", color::ERROR, true});
}

void App::showNotice(Notice newNotice)
{
	stopScreenRequest();
	notice = std::move(newNotice);
	state = State::Notice;
	gate.lock();
}

void App::closeNotice()
{
	if (notice.isResult)
		return leaveCommit();
	state = State::Ready;
	nextRefreshTime = 0;
	// Back to the review
	if (screen == Screen::Commit)
		gate.lock();
}

// To the list, loaded again because the versions of its files can have changed
void App::leaveCommit()
{
	// Even if this load is cancelled, both lists are loaded again when they are shown
	hasStatus = false;
	hasHistory = false;
	screen = Screen::Files;
	load();
}

void App::updateWrite(const Input& input)
{
	switch (state)
	{
	case State::Writing:
		if (!(input.down & KEY_B))
			return;
		request.cancel();
		// Only true if nothing left the console
		if (!request.wasSent())
			return commitFailed("You cancelled it before it was sent.");
		return startCheck();
	case State::Checking:
		if (input.down & KEY_B)
			showUnknown("You stopped the check.");
		return;
	case State::Unknown:
		if (input.down & KEY_X)
			return startCheck();
		// The id is kept, so that Y asks again
		if (input.down & KEY_B)
			leaveCommit();
		return;
	case State::Notice:
		if (input.down & (KEY_A | KEY_B))
			closeNotice();
		return;
	default:
		return;
	}
}

void App::drawReview() const
{
	ui::drawTextCut(pending.repoName, 24.0f, 12.0f, ui::BODY, color::MUTED, MESSAGE_WIDTH, ui::Cut::Start);
	ui::drawTextCut(getCommitText(pending.versions.size(), pending.branch), 24.0f, 30.0f, ui::BODY, color::ACCENT,
		MESSAGE_WIDTH);
	ui::drawRect(24.0f, MESSAGE_Y - 4.0f, MESSAGE_WIDTH, 1.0f, color::BAR);

	const float scale = review.isSmall ? ui::SMALL : ui::BODY;
	float y = MESSAGE_Y;
	// As it will look in the history. What is sent is the draft, as written.
	const auto draft = drafts.find(pending.repoId);
	const std::optional<TitleBadge> badge = draft == drafts.end()
			|| getTitleIndent(draft->second, MESSAGE_WIDTH).skip == 0 ? std::nullopt
		: getTitleBadge(getMessageTitle(draft->second), scale, MESSAGE_WIDTH);
	for (const MessageLine& line : review.lines)
	{
		float x = 24.0f;
		if (badge && &line == review.lines.data())
			x = drawTitleBadge(*badge, x, y, scale);
		ui::drawText(line.text, x, y, scale, line.isTitle ? color::ACCENT : color::TEXT);
		y += LINE_FACTOR * scale;
	}
	if (review.isCut)
		ui::drawText("The end of the message is not shown", 24.0f, y, scale, color::WARNING);
}

void App::drawCommitTop() const
{
	switch (state)
	{
	case State::Writing:
	{
		const std::string phase = getPhaseMessage(request.getPhase());
		return drawTopMessage("Committing...", color::ACCENT,
			phase.empty() ? "Waiting for the PC. Signing can take a moment." : phase);
	}
	case State::Checking:
		return drawTopMessage("Checking...", color::ACCENT, "Checking if the commit was made...");
	case State::Unknown:
		return drawTopMessage("Not known yet", color::WARNING, "It is not known yet if the commit was made.",
			unknownReason);
	case State::Notice:
		return drawTopMessage(notice.title, notice.color, notice.text, notice.note);
	default:
		return drawReview();
	}
}

void App::drawCommitBottom() const
{
	drawBar(getRepo().name);
	switch (state)
	{
	case State::Writing:
		return drawFooterText("B Cancel");
	case State::Checking:
		return drawFooterText("B Stop");
	case State::Unknown:
		return drawFooterText("X Check again   B Back");
	case State::Notice:
		return drawFooterText("A OK");
	default:
		break;
	}

	const float width = ui::BOTTOM_WIDTH - 2.0f * MARGIN;
	ui::drawParagraph(getCommitText(pending.versions.size(), pending.branch), MARGIN, 36.0f, ui::TITLE, color::TEXT,
		width, 3);
	if (pending.isListCut)
		ui::drawParagraph("The list was cut: only files that are listed can go in this commit.", MARGIN, 110.0f,
			ui::BODY, color::WARNING, width, 3);
	drawFooterText("A Commit   Y Edit message   B Back");
}
