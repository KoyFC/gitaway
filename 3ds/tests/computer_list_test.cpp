#include "check.hpp"
#include "computer_list.hpp"

namespace {

using Kind = ComputerRow::Kind;
using Found = std::vector<std::vector<Endpoint>>;

const Endpoint THERE = {0xC0A80102, 8421};

ComputerRow header(Kind kind)
{
	return {kind};
}

ComputerRow row(size_t computer, Route route)
{
	return {Kind::Computer, computer, route};
}

bool isSelected(const ComputerList& list, size_t computer, Route route)
{
	return list.getSelected() && *list.getSelected() == row(computer, route);
}

void testRows()
{
	ComputerList list;
	CHECK(list.getRows().empty() && !list.getSelected());
	// Desktop with Tailscale, Laptop unencrypted and Tower only in the local network
	list.setComputers({{"one", true, false}, {"two", false, true}, {"three", false, false}});
	list.startSearch();
	CHECK(list.getRows() == std::vector<ComputerRow>({header(Kind::LocalHeader), row(1, Route::Http),
		header(Kind::Searching), header(Kind::TailscaleHeader), row(0, Route::Tailscale)}));
	// Not the unencrypted one, which is above
	CHECK(isSelected(list, 0, Route::Tailscale));
	list.move(1);
	CHECK(isSelected(list, 0, Route::Tailscale));

	// A row appears above it, and it stays selected
	CHECK(list.setFound({{}, {}, {THERE}}, false));
	CHECK(list.getRows()[1] == row(2, Route::Lan) && list.getRows()[2] == row(1, Route::Http));
	CHECK(isSelected(list, 0, Route::Tailscale));
	CHECK(list.getEndpoints(2) == std::vector<Endpoint>({THERE}));
	// Another address of the same one changes no row
	CHECK(!list.setFound({{}, {}, {THERE, {THERE.address + 1, 8421}}}, false));
	CHECK(list.getEndpoints(2).size() == 2);

	// The ones found later go below the other encrypted ones, whatever their order in the
	// file, and above the unencrypted ones
	CHECK(list.setFound({{THERE}, {}, {THERE}}, false));
	CHECK(list.getRows()[1] == row(2, Route::Lan) && list.getRows()[2] == row(0, Route::Lan)
		&& list.getRows()[3] == row(1, Route::Http));
	CHECK(isSelected(list, 0, Route::Tailscale));
	CHECK(list.setFound({{THERE}, {}, {THERE}}, true));
	CHECK(list.getSearchStatus() == SearchStatus::Done && list.hasFound());
	CHECK(list.getRows().size() == 6 && isSelected(list, 0, Route::Tailscale));
	// Ignored after it ended
	CHECK(!list.setFound({{THERE}, {THERE}, {THERE}}, true));

	CHECK(list.select("three", Route::Lan) && isSelected(list, 2, Route::Lan));
	CHECK(!list.select("three", Route::Tailscale) && !list.select(0) && isSelected(list, 2, Route::Lan));
	list.move(-10);
	CHECK(isSelected(list, 2, Route::Lan));
	list.move(2);
	CHECK(isSelected(list, 1, Route::Http));
	list.move(10);
	CHECK(isSelected(list, 0, Route::Tailscale));

}

// What X does: the file is read again, and the computers are searched again
void searchAgain(ComputerList& list, const std::vector<ListedComputer>& computers)
{
	list.setComputers(computers);
	list.startSearch();
}

// While the selected row is not there, nothing is selected: never another computer, or
// the same one in another way
void testSearchAgain()
{
	// Desktop also unencrypted
	const std::vector<ListedComputer> computers = {{"one", false, true}, {"two", true, false}};
	ComputerList list;
	list.setComputers(computers);
	list.startSearch();
	list.setFound({{THERE}, {THERE}}, true);
	CHECK(list.select("one", Route::Lan));

	searchAgain(list, computers);
	CHECK(!list.getSelected());
	list.setFound({{}, {THERE}}, false);
	CHECK(!list.getSelected());
	list.setFound({{THERE}, {THERE}}, true);
	CHECK(isSelected(list, 0, Route::Lan));

	// The other one answers first
	list.select("two", Route::Lan);
	searchAgain(list, computers);
	list.setFound({{THERE}, {}}, false);
	CHECK(!list.getSelected());
	list.setFound({{THERE}, {THERE}}, true);
	CHECK(isSelected(list, 1, Route::Lan));

	// It never answers: the user has to move
	searchAgain(list, computers);
	list.setFound({{}, {}}, true);
	CHECK(!list.getSelected());
	list.move(1);
	CHECK(list.getSelected() != nullptr);

	// The rows that config.txt has are there at once
	for (const Route route : {Route::Tailscale, Route::Http})
	{
		const size_t computer = route == Route::Tailscale ? 1 : 0;
		CHECK(list.select(computers[computer].key, route));
		searchAgain(list, computers);
		CHECK(isSelected(list, computer, route));
	}

	// Its row left the file
	list.select("two", Route::Tailscale);
	searchAgain(list, {{"one", false, true}});
	CHECK(!list.getSelected());
}

// The unencrypted way is never selected by itself
void testUnencrypted()
{
	ComputerList list;
	list.setComputers({{"one", false, true}});
	list.startSearch();
	CHECK(!list.getSelected() && !list.hasSelectedBefore());
	CHECK(list.setFound({{}}, false) == false);
	CHECK(!list.getSelected());

	// The encrypted one arrives and is selected. It changes the rows, so a press of A on
	// that frame is ignored by the app.
	CHECK(list.setFound({{THERE}}, false));
	CHECK(isSelected(list, 0, Route::Lan));

	// Nothing found: there is still nothing selected
	ComputerList alone;
	alone.setComputers({{"one", false, true}});
	alone.startSearch();
	alone.setFound({{}}, true);
	CHECK(!alone.getSelected() && !alone.hasSelectedBefore());
	// Only when the user moves to it, and then it stays, also when another arrives above
	alone.move(1);
	CHECK(isSelected(alone, 0, Route::Http) && alone.hasSelectedBefore());
	alone.startSearch();
	CHECK(alone.setFound({{THERE}}, true));
	CHECK(isSelected(alone, 0, Route::Http));
}

// Where the selected row was, there is another one when A is pressed
void testRowUnderTheSelectedOne()
{
	ComputerList list;
	list.setComputers({{"one", false, true}, {"two", false, false}});
	list.startSearch();
	list.move(1);
	CHECK(isSelected(list, 0, Route::Http));
	const size_t place = static_cast<size_t>(list.getView().selected);

	// The app ignores the press on the frame of this change
	CHECK(list.setFound({{}, {THERE}}, false));
	CHECK(list.getRows()[place] == row(1, Route::Lan));
	// And A, then or later, still opens the one that was selected
	CHECK(isSelected(list, 0, Route::Http));
	CHECK(static_cast<size_t>(list.getView().selected) == place + 1);
}

void testNothingFound()
{
	ComputerList list;
	list.setComputers({{"one", false, false}});
	list.startSearch();
	CHECK(!list.getSelected());
	list.move(1);
	CHECK(!list.getSelected());
	CHECK(list.setFound({{}}, true));
	CHECK(list.getRows() == std::vector<ComputerRow>({header(Kind::LocalHeader), header(Kind::NothingFound)}));
	CHECK(!list.getSelected());

	// Stopped keeps what was found, and does not say that there is nothing
	list.startSearch();
	CHECK(list.stopSearch() && !list.stopSearch());
	CHECK(list.getRows() == std::vector<ComputerRow>({header(Kind::LocalHeader)}));
	list.startSearch();
	CHECK(list.setFound({{THERE}}, false));
	CHECK(isSelected(list, 0, Route::Lan));
	CHECK(!list.setFound({{THERE}, {THERE}}, false));
	list.stopSearch();
	CHECK(isSelected(list, 0, Route::Lan));
}

void testReadAgain()
{
	ComputerList list;
	list.setComputers({{"one", true, false}, {"two", true, false}});
	CHECK(list.select("two", Route::Tailscale));
	// In another order
	list.setComputers({{"two", true, false}, {"one", true, false}});
	CHECK(isSelected(list, 0, Route::Tailscale));
	// Not even after an error in the file
	list.setComputers({});
	list.setComputers({{"two", true, false}, {"one", true, false}});
	CHECK(isSelected(list, 0, Route::Tailscale));
	list.setComputers({{"one", true, false}});
	CHECK(!list.getSelected());
	list.setComputers({});
	CHECK(!list.getSelected() && list.getRows().empty());
}

// The longest list is scrolled, and the header comes back with the first computer
void testScroll()
{
	ComputerList list;
	std::vector<ListedComputer> computers;
	for (int i = 0; i < 8; i++)
		computers.push_back({"key" + std::to_string(i), true, false});
	list.setComputers(computers);
	list.startSearch();
	list.setFound(Found(8, {THERE}), true);
	CHECK(list.getRows().size() == 18);
	list.move(100);
	CHECK(isSelected(list, 7, Route::Tailscale));
	CHECK(list.getView().top == 18 - ListView::VISIBLE_ROWS);
	list.move(-100);
	CHECK(list.getView().top == 0 && list.getView().selected == 1);
	list.move(8);
	CHECK(isSelected(list, 0, Route::Tailscale));
}

} // namespace

void testComputerList()
{
	testRows();
	testUnencrypted();
	testRowUnderTheSelectedOne();
	testNothingFound();
	testReadAgain();
	testSearchAgain();
	testScroll();
}
