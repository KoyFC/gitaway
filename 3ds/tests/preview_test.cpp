#include "check.hpp"
#include "preview.hpp"

namespace {

void testCommitRows()
{
	CHECK(getCommitRows(0) == 1 && getCommitRows(3) == 4);
	CHECK(!getFileIndex(0, 3) && getFileIndex(1, 3) == 0u && getFileIndex(3, 3) == 2u);
	CHECK(!getFileIndex(4, 3) && !getFileIndex(-1, 3) && !getFileIndex(1, 0));
}

void testDelay()
{
	PreviewPlan plan;
	CHECK(!plan.isDue(1'000'000));

	// Moving through a list
	for (int i = 0; i < 30; i++)
	{
		plan.select({std::to_string(i), "v"}, static_cast<uint64_t>(i) * 100);
		CHECK(!plan.isDue(static_cast<uint64_t>(i) * 100 + 99));
	}
	CHECK(!plan.isDue(2900 + PreviewPlan::DELAY_MS - 1));
	CHECK(plan.isDue(2900 + PreviewPlan::DELAY_MS));
	// A held direction repeats more slowly than the delay
	CHECK(!plan.isDue(10'000, true));
}

void testResponses()
{
	PreviewPlan plan;
	plan.select({"a", "1"}, 0);
	CHECK(plan.start() == "a");
	CHECK(plan.isLoading("a") && !plan.isLoaded("a"));
	// Only one at a time
	plan.select({"b", "1"}, 10);
	CHECK(!plan.isDue(10'000));

	// The one of a file that is not selected any more is dropped
	CHECK(!plan.finish(true));
	CHECK(!plan.isLoaded("a") && !plan.isLoaded("b") && plan.isDue(10'000));

	plan.start();
	CHECK(plan.finish(true));
	plan.store({"b", "1"}, "1");
	CHECK(plan.isLoaded("b") && !plan.isLoaded("a") && !plan.isDue(10'000));

	// Going to another file and back before it is asked for
	plan.select({"a", "1"}, 20'000);
	plan.select({"b", "1"}, 20'100);
	CHECK(plan.isLoaded("b") && !plan.isDue(30'000));

	// A new version: the old one stays, and the new one is asked for at once
	plan.select({"b", "2"}, 40'000);
	CHECK(plan.isLoaded("b") && !plan.isFresh({"b", "2"}) && plan.isDue(40'000));
	plan.start();
	// Another change while it was on its way
	plan.select({"b", "3"}, 40'100);
	CHECK(plan.finish(true));
	plan.store({"b", "2"}, "2");
	CHECK(plan.isDue(40'200));

	// The server was ahead of the list, which catches up later
	plan.store({"b", "3"}, "4");
	CHECK(plan.isFresh({"b", "3"}) && plan.isFresh({"b", "4"}) && !plan.isFresh({"b", "5"}));
	// Once it has, going back to the one from before is a change
	plan.select({"b", "4"}, 40'300);
	CHECK(!plan.isDue(50'000));
	plan.select({"b", "3"}, 50'000);
	CHECK(plan.isDue(50'000));

	CHECK(!plan.isLoaded(""));
	plan.reset();
	CHECK(!plan.isLoaded("b"));
}

void testFailures()
{
	PreviewPlan plan;
	plan.select({"a", "1"}, 0);
	plan.start();
	CHECK(!plan.finish(false));
	CHECK(plan.hasFailed("a") && !plan.isDue(10'000));

	// A new version, X or another file try again
	plan.select({"a", "2"}, 10'000);
	CHECK(plan.isDue(10'000));
	plan.start();
	plan.finish(false);
	plan.retry();
	CHECK(!plan.hasFailed("a") && plan.isDue(20'000));
	plan.start();
	plan.finish(false);
	plan.select({"b", "1"}, 30'000);
	plan.select({"a", "2"}, 30'001);
	CHECK(!plan.hasFailed("a") && plan.isDue(40'000));

	// The failure of another file is not one of the selected
	plan.start();
	plan.select({"b", "1"}, 40'000);
	CHECK(!plan.finish(false));
	CHECK(!plan.hasFailed("b") && !plan.hasFailed("a"));

	plan.select({"a", "2"}, 50'000);
	plan.start();
	plan.cancel();
	CHECK(!plan.isLoading("a") && plan.isDue(60'000));
	// Nothing was in flight
	CHECK(!plan.finish(true));

	plan.select({}, 70'000);
	CHECK(!plan.isDue(80'000));
}

} // namespace

void testPreview()
{
	testCommitRows();
	testDelay();
	testResponses();
	testFailures();
}
