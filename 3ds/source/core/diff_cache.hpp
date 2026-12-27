#pragma once

#include "api.hpp"
#include "patch.hpp"
#include "preview.hpp"

#include <cstddef>
#include <list>
#include <optional>
#include <string>
#include <string_view>

// A diff with everything that is needed to show it again as it was
struct LoadedDiff
{
	PreviewKey key;
	// The version that the server answered
	std::string answeredVersion;
	std::string etag;
	// Without its patch, which is below
	FileDiff diff;
	Patch patch;
	float topLine = 0.0f;
	float leftColumn = 0.0f;
};

// The last diffs that were seen, so that going back to a file loads nothing.
// The one on screen is not here: it is taken out, and put back when it leaves.
class DiffCache
{
public:
	static constexpr size_t MAX_DIFFS = 32;
	// The Old 3DS has little memory. Most diffs take a few KiB.
	static constexpr size_t MAX_BYTES = 1024 * 1024;

	// In place of the one of the same target. The oldest ones leave if there is no room.
	void put(LoadedDiff loaded);
	std::optional<LoadedDiff> take(std::string_view target);
	void clear();

	size_t getCount() const { return diffs.size(); }

private:
	// The newest first
	std::list<LoadedDiff> diffs;
	size_t bytes = 0;
};
