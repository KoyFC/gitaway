#include "check.hpp"
#include "diff_cache.hpp"

namespace {

LoadedDiff makeDiff(const std::string& target, const std::string& version, const std::string& text)
{
	LoadedDiff loaded;
	loaded.key = {target, version};
	loaded.answeredVersion = version;
	loaded.patch.set(text);
	loaded.topLine = 3.0f;
	return loaded;
}

} // namespace

void testDiffCache()
{
	DiffCache cache;
	CHECK(!cache.take("a"));
	cache.put(makeDiff("a", "1", "+one\n+two"));
	cache.put(makeDiff("b", "1", "+b"));
	// A newer one takes the place of the old one
	cache.put(makeDiff("a", "2", "+three"));
	CHECK(cache.getCount() == 2);

	const std::optional<LoadedDiff> a = cache.take("a");
	CHECK(a && a->key.version == "2" && a->patch.getLineCount() == 1 && a->patch.getLine(0) == "+three");
	CHECK(a && a->topLine == 3.0f);
	CHECK(!cache.take("a") && cache.getCount() == 1);

	// The oldest ones leave first
	for (size_t i = 0; i < DiffCache::MAX_DIFFS; i++)
		cache.put(makeDiff(std::to_string(i), "", "+x"));
	CHECK(cache.getCount() == DiffCache::MAX_DIFFS && !cache.take("b") && cache.take("0"));

	// And by size, also counting the short lines of a patch
	const std::string big(300 * 1024, 'x');
	for (const char* target : {"big1", "big2", "big3", "big4"})
		cache.put(makeDiff(target, "", big));
	CHECK(cache.getCount() == 3 && !cache.take("big1") && cache.take("big2") && cache.take("big4"));
	cache.put(makeDiff("lines", "", std::string(DiffCache::MAX_BYTES / 4, '\n')));
	CHECK(!cache.take("lines") && cache.getCount() == 0);

	// What was taken out leaves its room
	for (int i = 0; i < 20; i++)
	{
		cache.put(makeDiff("big", "", big));
		CHECK(cache.take("big"));
	}
	for (int i = 0; i < 2; i++)
	{
		for (const char* target : {"big1", "big2", "big3"})
			cache.put(makeDiff(target, "", big));
		CHECK(cache.getCount() == 3);
		cache.clear();
		CHECK(cache.getCount() == 0 && !cache.take("big1"));
	}
}
