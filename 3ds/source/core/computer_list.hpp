#pragma once

#include "connection.hpp"
#include "list_view.hpp"

#include <string>
#include <vector>

// The computers of the first screen: the ones of the local network apart from the ones
// of Tailscale. A computer can be in both, with a row for each way of reaching it.

struct ListedComputer
{
	std::string key;
	// What config.txt says of it
	bool hasTailscale = false;
	bool hasHttp = false;
};

struct ComputerRow
{
	enum class Kind
	{
		LocalHeader,
		TailscaleHeader,
		// That the search goes on
		Searching,
		// That it found nothing
		NothingFound,
		Computer,
	};

	Kind kind = Kind::Computer;
	// Only for Computer: its position in the list that was set, and how it is reached
	size_t computer = 0;
	Route route = Route::Lan;

	bool operator==(const ComputerRow&) const = default;
};

enum class SearchStatus
{
	// Not searched yet, or stopped before it ended
	Stopped,
	Searching,
	Done,
};

class ComputerList
{
public:
	// Drops what was found. The selection is on one way to one computer: while that row is
	// not there, nothing is selected, so that A never opens another one. Until something
	// has been selected, the first row that is encrypted is, and never one that is not.
	void setComputers(std::vector<ListedComputer> newComputers);
	// Drops what was found
	void startSearch();
	// Where each computer has answered from so far, in their order. It returns true if
	// the rows changed. Ignored unless searching.
	bool setFound(const std::vector<std::vector<Endpoint>>& newFound, bool isFinished);
	// What was found stays
	bool stopSearch();

	SearchStatus getSearchStatus() const { return status; }
	// If any computer answered
	bool hasFound() const { return !arrivals.empty(); }
	const std::vector<Endpoint>& getEndpoints(size_t computer) const { return found[computer]; }

	const std::vector<ComputerRow>& getRows() const { return rows; }
	const ListView& getView() const { return view; }
	// Null if nothing is selected
	const ComputerRow* getSelected() const;
	// If something has ever been, even if it is not in the list now
	bool hasSelectedBefore() const { return !wantedKey.empty(); }
	// To the next computer in that direction, over the rows that are not one. Without a
	// selection, to the nearest one.
	void move(int distance);
	// false if that row is not a computer
	bool select(size_t row);
	// false if it is not in the list
	bool select(const std::string& key, Route route);

private:
	bool rebuild();
	bool isComputer(int row) const;
	void showSelected(int row);

	std::vector<ListedComputer> computers;
	std::vector<std::vector<Endpoint>> found;
	// The ones that answered, in the order that they did, so that no row moves up
	std::vector<size_t> arrivals;
	SearchStatus status = SearchStatus::Stopped;
	std::vector<ComputerRow> rows;
	ListView view;
	// Empty until something has been selected
	std::string wantedKey;
	Route wantedRoute = Route::Lan;
	bool isShown = false;
};
