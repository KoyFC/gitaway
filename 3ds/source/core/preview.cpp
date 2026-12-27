#include "preview.hpp"

void PreviewPlan::select(const PreviewKey& key, uint64_t now)
{
	// A new version of the same file doesn't have to wait
	if (key.target != selected.target)
	{
		selectedTime = now;
		failed = {};
	}
	// The list has caught up with what was answered. From here, going back to the
	// version from before is a change, such as an edit that is undone.
	if (key.target == loaded.target && key.version == loadedAnswer)
		loaded.version = loadedAnswer;
	selected = key;
}

bool PreviewPlan::isDue(uint64_t now, bool isMoving) const
{
	return !isMoving && !selected.target.empty() && inFlight.target.empty() && now - selectedTime >= DELAY_MS && !isFresh(selected)
		&& failed != selected;
}

const std::string& PreviewPlan::start()
{
	inFlight = selected;
	return inFlight.target;
}

bool PreviewPlan::finish(bool isOk)
{
	const PreviewKey asked = inFlight;
	inFlight = {};
	if (asked.target.empty() || asked.target != selected.target)
		return false;
	if (!isOk)
		failed = asked;
	return isOk;
}

void PreviewPlan::store(const PreviewKey& key, const std::string& answeredVersion)
{
	loaded = key;
	loadedAnswer = answeredVersion;
	failed = {};
}

// The answer can be newer than the list, which is then not a reason to ask again
bool PreviewPlan::isFresh(const PreviewKey& key) const
{
	return isLoaded(key.target) && (key.version == loaded.version || key.version == loadedAnswer);
}
