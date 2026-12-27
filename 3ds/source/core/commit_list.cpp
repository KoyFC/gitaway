#include "commit_list.hpp"

#include <algorithm>
#include <utility>

void CommitList::replace(HistoryPage page)
{
	const std::string selectedHash = getSelected() ? getSelected()->hash : "";
	commits.clear();
	view = {};
	append(std::move(page));
	for (int i = 0; i < view.count; i++)
	{
		if (commits[static_cast<size_t>(i)].hash == selectedHash)
		{
			view.move(i);
			break;
		}
	}
}

void CommitList::append(HistoryPage page)
{
	const size_t count = std::min(page.commits.size(), MAX_COMMITS - commits.size());
	for (size_t i = 0; i < count; i++)
		commits.push_back(std::move(page.commits[i]));
	// An empty page would be asked for again and again
	hasMore = count < page.commits.size() || (page.hasMore && !page.commits.empty());
	view.setCount(static_cast<int>(commits.size()));
}

bool CommitList::needsMore() const
{
	return hasMore && commits.size() < MAX_COMMITS && view.selected >= view.count - view.rows;
}

const CommitInfo* CommitList::getSelected() const
{
	const size_t index = static_cast<size_t>(view.selected);
	return index < commits.size() ? &commits[index] : nullptr;
}
