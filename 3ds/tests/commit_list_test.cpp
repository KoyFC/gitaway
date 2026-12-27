#include "check.hpp"
#include "commit_list.hpp"

namespace {

HistoryPage makePage(int first, int count, bool hasMore)
{
	HistoryPage page;
	for (int i = first; i < first + count; i++)
		page.commits.push_back({std::to_string(i), "", "", "", ""});
	page.hasMore = hasMore;
	return page;
}

} // namespace

void testCommitList()
{
	CommitList list;
	CHECK(!list.getSelected() && !list.needsMore() && !list.isFull());
	list.replace(makePage(0, 0, false));
	CHECK(!list.getSelected() && !list.needsMore());

	list.replace(makePage(0, 50, true));
	CHECK(list.view.count == 50 && !list.needsMore());
	list.view.move(42);
	CHECK(!list.needsMore());
	list.view.move(1);
	CHECK(list.needsMore());
	list.append(makePage(50, 50, true));
	CHECK(list.view.count == 100 && list.view.selected == 43 && !list.needsMore());

	// A newer commit moves the selected one down
	HistoryPage reloaded = makePage(0, 50, true);
	reloaded.commits.insert(reloaded.commits.begin(), {"new", "", "", "", ""});
	list.replace(std::move(reloaded));
	CHECK(list.view.selected == 44 && list.getSelected()->hash == "43");

	// Gone from the first page, it starts at the top
	list.view.move(6);
	list.replace(makePage(100, 50, true));
	CHECK(list.view.selected == 0 && list.view.top == 0);

	list.append(makePage(0, 0, true));
	CHECK(!list.hasMore);

	list.replace(makePage(0, 50, true));
	for (int i = 1; i < 10; i++)
		list.append(makePage(i * 50, 50, true));
	CHECK(list.commits.size() == CommitList::MAX_COMMITS && list.isFull());
	list.view.move(1000);
	CHECK(!list.needsMore());
	list.append(makePage(500, 50, false));
	CHECK(list.commits.size() == CommitList::MAX_COMMITS && list.isFull());
}
