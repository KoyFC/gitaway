#include "computer_list.hpp"

#include <cstdlib>

void ComputerList::setComputers(std::vector<ListedComputer> newComputers)
{
	computers = std::move(newComputers);
	found.assign(computers.size(), {});
	arrivals.clear();
	status = SearchStatus::Stopped;
	rows.clear();
	view = {};
	isShown = false;
	rebuild();
}

void ComputerList::startSearch()
{
	found.assign(computers.size(), {});
	arrivals.clear();
	status = SearchStatus::Searching;
	rebuild();
}

bool ComputerList::setFound(const std::vector<std::vector<Endpoint>>& newFound, bool isFinished)
{
	if (status != SearchStatus::Searching || newFound.size() != computers.size())
		return false;
	for (size_t i = 0; i < computers.size(); i++)
	{
		if (found[i].empty() && !newFound[i].empty())
			arrivals.push_back(i);
		found[i] = newFound[i];
	}
	if (isFinished)
		status = SearchStatus::Done;
	return rebuild();
}

bool ComputerList::stopSearch()
{
	if (status != SearchStatus::Searching)
		return false;
	status = SearchStatus::Stopped;
	return rebuild();
}

const ComputerRow* ComputerList::getSelected() const
{
	return isShown ? &rows[static_cast<size_t>(view.selected)] : nullptr;
}

void ComputerList::move(int distance)
{
	if (!isShown)
	{
		for (int away = 0; away < view.count && !isShown; away++)
			for (const int row : {view.selected - away, view.selected + away})
				if (!isShown && isComputer(row))
					showSelected(row);
		return;
	}

	const int step = distance < 0 ? -1 : 1;
	int target = view.selected;
	// As far as asked, and then to the next one that can be selected
	int steps = std::abs(distance);
	for (int row = view.selected + step; row >= 0 && row < view.count && steps > 0; row += step)
	{
		steps--;
		if (isComputer(row))
			target = row;
		else if (steps == 0)
			steps = 1;
	}
	showSelected(target);
}

bool ComputerList::select(size_t row)
{
	if (!isComputer(static_cast<int>(row)))
		return false;
	showSelected(static_cast<int>(row));
	return true;
}

bool ComputerList::select(const std::string& key, Route route)
{
	for (size_t i = 0; i < rows.size(); i++)
		if (rows[i].kind == ComputerRow::Kind::Computer && rows[i].route == route
			&& computers[rows[i].computer].key == key)
			return select(i);
	return false;
}

bool ComputerList::isComputer(int row) const
{
	return row >= 0 && row < static_cast<int>(rows.size())
		&& rows[static_cast<size_t>(row)].kind == ComputerRow::Kind::Computer;
}

void ComputerList::showSelected(int row)
{
	view.move(row - view.selected);
	isShown = true;
	wantedKey = computers[rows[static_cast<size_t>(row)].computer].key;
	wantedRoute = rows[static_cast<size_t>(row)].route;
	// The header above the first one comes back with it
	bool isFirst = true;
	for (int i = 0; i < view.selected; i++)
		isFirst = isFirst && !isComputer(i);
	if (isFirst && view.selected < view.rows)
		view.top = 0;
}

bool ComputerList::rebuild()
{
	std::vector<ComputerRow> newRows;
	if (!computers.empty())
		newRows.push_back({ComputerRow::Kind::LocalHeader});
	// The encrypted ones first
	for (const size_t i : arrivals)
		newRows.push_back({ComputerRow::Kind::Computer, i, Route::Lan});
	for (size_t i = 0; i < computers.size(); i++)
		if (computers[i].hasHttp)
			newRows.push_back({ComputerRow::Kind::Computer, i, Route::Http});
	if (!computers.empty() && status == SearchStatus::Searching)
		newRows.push_back({ComputerRow::Kind::Searching});
	else if (!computers.empty() && status == SearchStatus::Done && arrivals.empty())
		newRows.push_back({ComputerRow::Kind::NothingFound});
	bool hasHeader = false;
	for (size_t i = 0; i < computers.size(); i++)
		if (computers[i].hasTailscale)
		{
			if (!hasHeader)
				newRows.push_back({ComputerRow::Kind::TailscaleHeader});
			hasHeader = true;
			newRows.push_back({ComputerRow::Kind::Computer, i, Route::Tailscale});
		}
	if (newRows == rows)
		return false;

	rows = std::move(newRows);
	view.count = static_cast<int>(rows.size());
	view.move(0);
	isShown = false;
	// Only what was selected, or the first encrypted one if nothing ever was: the other
	// way has to be chosen
	if (select(wantedKey, wantedRoute) || !wantedKey.empty())
		return true;
	for (size_t i = 0; i < rows.size(); i++)
		if (rows[i].route != Route::Http && select(i))
			break;
	return true;
}
