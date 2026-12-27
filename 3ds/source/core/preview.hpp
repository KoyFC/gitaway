#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

// The diff of the selected file, shown while its list is on screen

// The rows of the files of a commit: the first one is its message
constexpr int getCommitRows(size_t fileCount)
{
	return static_cast<int>(fileCount) + 1;
}

// Nothing for the row of the message, and for rows that don't exist
constexpr std::optional<size_t> getFileIndex(int row, size_t fileCount)
{
	if (row < 1 || static_cast<size_t>(row) > fileCount)
		return std::nullopt;
	return static_cast<size_t>(row - 1);
}

// Which diff is asked for: its target, and the version of the file in the list,
// which is empty when it can't change. An empty target is no diff.
struct PreviewKey
{
	std::string target;
	std::string version;

	bool operator==(const PreviewKey&) const = default;
};

// When to ask for a preview, and whose is the one that arrives and the one that
// is kept. There is at most one in flight.
class PreviewPlan
{
public:
	// Moving fast through a list asks for nothing
	static constexpr uint64_t DELAY_MS = 250;

	// What is selected now. Called before the other ones.
	void select(const PreviewKey& key, uint64_t now);
	// isMoving: a direction is held, so the selection is not still even between moves
	bool isDue(uint64_t now, bool isMoving = false) const;
	// The selected one is being asked for
	const std::string& start();
	// Returns true if what arrived is of the selected file, and has to be kept
	// with store(). A failure is remembered, so that it is not asked for again.
	bool finish(bool isOk);
	// The diff that is kept, with the version in the list when it was asked for
	// and the one that the server answered
	void store(const PreviewKey& key, const std::string& answeredVersion);
	const PreviewKey& getInFlight() const { return inFlight; }
	const PreviewKey& getLoaded() const { return loaded; }
	const std::string& getAnsweredVersion() const { return loadedAnswer; }

	// The request in flight was dropped
	void cancel() { inFlight = {}; }
	void retry() { failed = {}; }
	// What is kept is not valid any more
	void reset() { loaded = {}; }

	// Only what is loaded for a target can be shown as it
	bool isLoaded(std::string_view target) const { return !target.empty() && loaded.target == target; }
	// Also with the version that is in the list
	bool isFresh(const PreviewKey& key) const;
	bool isLoading(std::string_view target) const { return !target.empty() && inFlight.target == target; }
	bool hasFailed(std::string_view target) const { return !target.empty() && failed.target == target; }

private:
	PreviewKey selected;
	uint64_t selectedTime = 0;
	PreviewKey inFlight;
	PreviewKey loaded;
	std::string loadedAnswer;
	PreviewKey failed;
};
