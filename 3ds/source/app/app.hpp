#pragma once

#include "api.hpp"
#include "commit_list.hpp"
#include "config.hpp"
#include "diff_cache.hpp"
#include "list_view.hpp"
#include "message_layout.hpp"
#include "patch.hpp"
#include "preview.hpp"
#include "release_gate.hpp"
#include "request_worker.hpp"
#include "selection.hpp"

#include <3ds.h>

#include <map>
#include <string>
#include <vector>

struct Input
{
	// Buttons pressed in this frame
	u32 down;
	// Same, but repeated while a button is held
	u32 repeated;
	u32 held;
	circlePosition circle;
	touchPosition touch;
};

// The screens (repos -> files -> diff, or the commit; and history -> commit -> diff)
// and the request that fills each one
class App
{
public:
	App() { load(); }

	void update(const Input& input);
	bool wantsExit() const { return isExiting; }
	void drawTop() const;
	void drawBottom() const;

private:
	// Lines of a diff on the top screen: all of it, or below the header of a preview
	static constexpr int DIFF_LINES = 16;
	static constexpr int PREVIEW_LINES = 13;
	static constexpr float PREVIEW_Y = 34.0f;

	// What the request is for while the screen is not waiting for it. There is one
	// request at a time, so a response is always of the last thing that was asked.
	enum class Task
	{
		None,
		Refresh,
		// Older commits
		More,
		Preview,
	};

	enum class Screen
	{
		Repos,
		Files,
		Diff,
		// The review of a commit, and everything about sending it
		Commit,
		// The other tab of a repo, and what is opened from it
		History,
		HistoryCommit,
		HistoryDiff,
	};

	enum class State
	{
		Loading,
		Failed,
		Ready,
		// The commit has been sent
		Writing,
		// Asking the server if it was made
		Checking,
		// It is not known if it was made
		Unknown,
		// A message that has to be closed
		Notice,
	};

	// What a commit is made of, fixed when its review opens
	struct PendingCommit
	{
		std::string repoId;
		std::string repoName;
		std::string branch;
		std::string snapshot;
		std::vector<std::string> versions;
		// The list that was on screen did not have all the files
		bool isListCut = false;
	};

	struct Notice
	{
		std::string title;
		std::string text;
		std::string note;
		u32 color = 0;
		// Closing it reloads the list, because the files can have changed
		bool isResult = false;
	};

	// Cancels whatever is being asked for
	void stopRequest();
	// The same, but a preview is left to end, as cancelling closes the connection
	void stopScreenRequest();
	// Asks the server for the content of the current screen
	void load();
	void finishLoad();
	// Same as loading, but the current content stays on screen meanwhile
	void startRefresh();
	void finishRefresh();
	// failed is only for the network and the server
	void scheduleRefresh(bool failed, uint64_t durationMs);
	bool parseResponse();
	void fail(std::string message);
	bool readConfig();
	// To the computer in use, and only to it
	void send(const std::string& target, const std::string& etag, const std::string& body = "");
	std::string getTarget() const;
	std::string getRequestErrorMessage();
	// For a response that is not a success
	std::string getRefusalMessage() const;

	void goBack();
	void updateList(ListView& list, const Input& input);
	void openSelected();
	void updateFileList(const Input& input);
	void toggleFile(int index);
	void pressStart();
	bool hasPreview() const { return screen == Screen::Files || screen == Screen::HistoryCommit; }
	// The diff of the selected file, also while it is in full screen
	PreviewKey getPreviewKey() const;
	void startPreview();
	void finishPreview();
	// Keeps the diff that is loaded for later, and leaves none
	void stashDiff();
	// Brings back the one of the selected file, if it is kept
	void restoreDiff();
	void openDiff();

	// In app_diff.cpp
	void updateDiff(const Input& input);
	void scrollWithPad(const Input& input, int visibleLines);
	void scrollDiff(float lines, float columns, int visibleLines);
	void drawPatch(float top, int visibleLines) const;
	void drawPreview() const;
	void drawDiff() const;
	void drawDiffDetails() const;

	const Repo& getRepo() const { return repoList.repos[static_cast<size_t>(repoView.selected)]; }
	// Null if there is none selected
	const ChangedFile* getFile() const;
	bool isRepoTab() const { return screen == Screen::Files || screen == Screen::History; }
	Selection& getSelection() { return selections[getRepo().id]; }
	// The same, to draw it
	const Selection& findSelection() const;
	bool hasBoxes() const { return repoList.canWrite; }
	const std::string& getDraft() const;

	// In app_commit.cpp
	void startCommit();
	void editMessage();
	void openReview();
	void sendCommit();
	void finishWrite();
	void startCheck();
	void finishCheck();
	void showUnknown(std::string reason);
	void commitDone(const std::string& hash);
	void commitFailed(std::string reason);
	void showNotice(Notice newNotice);
	void closeNotice();
	void leaveCommit();
	void updateWrite(const Input& input);
	void drawFooterText(std::string_view text, u32 color) const;
	void drawFooterText(std::string_view text) const;
	void drawReview() const;
	void drawCommitTop() const;
	void drawCommitBottom() const;

	// In app_history.cpp
	void showTab(Tab tab);
	bool updateTabs(const Input& input);
	void startLoadMore();
	void finishLoadMore();
	void layoutDetails();
	void updateHistory(const Input& input);
	void drawHistoryDetails() const;
	void drawHistoryList() const;
	void drawCommitMessage() const;
	void drawCommitFiles() const;

	void drawRepoDetails() const;
	void drawFileDetails() const;
	void drawRepoList() const;
	void drawFileList() const;

	Screen screen = Screen::Repos;
	State state = State::Loading;
	std::string errorMessage;

	Task task = Task::None;
	bool hasRefreshFailed = false;
	uint64_t nextRefreshTime = 0;
	int refreshFailures = 0;
	// The version of the content on screen, so that the server only sends it if it changed
	std::string etag;

	Config config;
	// The one of the config that the requests are for
	Computer computer;
	RequestWorker request;

	RepoList repoList;
	ListView repoView;
	RepoStatus repoStatus;
	ListView fileView;
	// false until the list of changes of this repo has arrived
	bool hasStatus = false;

	CommitList history;
	// false until it has arrived, and after anything that can have added a commit
	bool hasHistory = false;
	// The snapshot of the list of changes that it was loaded with
	std::string historySnapshot;
	// Why older commits could not be loaded, until it is tried again
	std::string moreError;

	CommitDetails details;
	ListView detailsView;
	MessageLayout detailsMessage;

	// Of one file: the one in full screen, or the preview over its list
	FileDiff diff;
	Patch patch;
	PreviewPlan preview;
	// Not the one of the list
	std::string previewEtag;
	std::string previewError;
	DiffCache diffCache;
	// With decimals, so that the circle pad can move slowly
	float topLine = 0.0f;
	float leftColumn = 0.0f;

	// These three are kept while the app is open, by the id of the repo
	std::map<std::string, Selection> selections;
	std::map<std::string, std::string> drafts;
	// The ids of the commits that were sent and have no answer yet
	std::map<std::string, std::string> unresolvedCommits;

	PendingCommit pending;
	MessageLayout review;
	Notice notice;
	std::string unknownReason;
	// What the failed screen says, and if it can be tried again
	const char* failureTitle = "";
	bool canRetry = true;
	bool needsKeyboard = false;
	ReleaseGate gate;
	bool isExitArmed = false;
	bool isExiting = false;
};
