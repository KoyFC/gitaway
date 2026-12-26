#pragma once

#include "api.hpp"
#include "config.hpp"
#include "list_view.hpp"
#include "patch.hpp"
#include "request_worker.hpp"

#include <3ds.h>

#include <string>

struct Input
{
	// Buttons pressed in this frame
	u32 down;
	// Same, but repeated while a button is held
	u32 repeated;
	circlePosition circle;
	touchPosition touch;
};

// The three screens (repos -> files -> diff) and the request that fills each one
class App
{
public:
	App() { load(); }

	void update(const Input& input);
	void drawTop() const;
	void drawBottom() const;

private:
	enum class Screen
	{
		Repos,
		Files,
		Diff,
	};

	enum class State
	{
		Loading,
		Failed,
		Ready,
	};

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
	std::string getTarget() const;
	std::string getRequestErrorMessage();

	void goBack();
	void updateList(ListView& list, const Input& input);
	void openSelected();
	void updateDiff(const Input& input);
	void scrollDiff(float lines, float columns);

	const Repo& getRepo() const { return repoList.repos[static_cast<size_t>(repoView.selected)]; }
	const ChangedFile& getFile() const { return repoStatus.files[static_cast<size_t>(fileView.selected)]; }

	void drawRepoDetails() const;
	void drawFileDetails() const;
	void drawPatch() const;
	void drawRepoList() const;
	void drawFileList() const;
	void drawDiffDetails() const;

	Screen screen = Screen::Repos;
	State state = State::Loading;
	std::string errorMessage;

	bool isRefreshing = false;
	bool hasRefreshFailed = false;
	uint64_t nextRefreshTime = 0;
	int refreshFailures = 0;
	// The version of the content on screen, so that the server only sends it if it changed
	std::string etag;

	Config config;
	RequestWorker request;

	RepoList repoList;
	ListView repoView;
	RepoStatus repoStatus;
	ListView fileView;

	FileDiff diff;
	bool isStagedSide = false;
	Patch patch;
	// With decimals, so that the circle pad can move slowly
	float topLine = 0.0f;
	float leftColumn = 0.0f;
};
