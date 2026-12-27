#pragma once

#include "api.hpp"
#include "list_view.hpp"

#include <string>
#include <vector>

// The history of a repo, loaded in pages
struct CommitList
{
	// Each one takes up to about 2.2 KiB, so all of them take about 1.1 MiB at most
	static constexpr size_t MAX_COMMITS = 500;

	std::vector<CommitInfo> commits;
	ListView view;
	// The server has older ones
	bool hasMore = false;

	// With the first page, staying on the selected commit if it is still there
	void replace(HistoryPage page);
	void append(HistoryPage page);
	// The selection is near the end, and there is room for more
	bool needsMore() const;
	// There are older ones that will not be asked for
	bool isFull() const { return hasMore && commits.size() >= MAX_COMMITS; }
	// Null if the list is empty
	const CommitInfo* getSelected() const;
};
