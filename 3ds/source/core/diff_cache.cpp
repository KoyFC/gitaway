#include "diff_cache.hpp"

#include <algorithm>
#include <utility>

void LoadedDiff::setContent(FileDiff newDiff, const std::string& newEtag)
{
	patch.set(std::move(newDiff.patch).value_or(""), getLanguage(newDiff.path));
	newDiff.patch.reset();
	diff = std::move(newDiff);
	etag = newEtag;
}

void DiffCache::put(LoadedDiff loaded)
{
	take(loaded.key.target);
	bytes += loaded.patch.getBytes();
	diffs.push_front(std::move(loaded));
	while (diffs.size() > MAX_DIFFS || bytes > MAX_BYTES)
	{
		bytes -= diffs.back().patch.getBytes();
		diffs.pop_back();
	}
}

void DiffCache::clear()
{
	diffs.clear();
	bytes = 0;
}

std::optional<LoadedDiff> DiffCache::take(std::string_view target)
{
	const auto found = std::find_if(diffs.begin(), diffs.end(),
		[target](const LoadedDiff& loaded) { return loaded.key.target == target; });
	if (found == diffs.end())
		return std::nullopt;
	std::optional<LoadedDiff> loaded = std::move(*found);
	bytes -= loaded->patch.getBytes();
	diffs.erase(found);
	return loaded;
}
