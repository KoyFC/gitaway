#include "check.hpp"
#include "selection.hpp"

namespace {

ChangedFile file(const std::string& path, bool isBlocked = false)
{
	ChangedFile result;
	result.path = path;
	result.version = "v" + path;
	if (isBlocked)
		result.blocked = "only-copy";
	return result;
}

using Versions = std::vector<std::string>;

// What a list of a repo with many changes can do to a selection
void testCutLists()
{
	const std::vector<ChangedFile> shown = {file("a"), file("b"), file("locked", true)};
	const std::vector<ChangedFile> slid = {file("b"), file("hidden"), file("locked", true)};

	// Uncheck all, then a hidden file slides in
	Selection none;
	none.update(shown, true);
	none.toggleAll(shown);
	none.update(slid, true);
	CHECK(none.getMark(slid) == Mark::None);
	// It stays so in the lists after that, also in a whole one
	none.update({file("b"), file("hidden"), file("more")}, false);
	CHECK(!none.isChecked(file("hidden")) && !none.isChecked(file("more")) && !none.isChecked(file("b")));
	// After a whole list, what is new is checked again
	none.update({file("b"), file("later")}, false);
	CHECK(none.isChecked(file("later")) && !none.isChecked(file("b")));

	// Everything checked and committed: the next files arrive checked. A blocked
	// file is not one that was left unchecked.
	Selection all;
	all.update(shown, true);
	const std::vector<ChangedFile> next = {file("c"), file("d"), file("locked", true)};
	all.update(next, true);
	CHECK(all.getMark(next) == Mark::All);

	// One unchecked, then a new file arrives
	Selection one;
	one.update(shown, true);
	one.toggle(shown[1]);
	const std::vector<ChangedFile> grown = {file("a"), file("aa"), file("b")};
	one.update(grown, true);
	CHECK(one.isChecked(grown[0]) && !one.isChecked(grown[1]) && !one.isChecked(grown[2]));
	// It can be checked like any other
	one.toggle(grown[1]);
	one.update(grown, true);
	CHECK(one.isChecked(grown[1]));

	// The list was not cut before, so what is new is checked
	Selection whole;
	whole.update(shown, false);
	whole.toggle(shown[0]);
	whole.update(slid, true);
	CHECK(whole.isChecked(slid[1]));
}

} // namespace

void testSelection()
{
	testCutLists();

	Selection selection;
	std::vector<ChangedFile> files = {file("a"), file("b"), file("locked", true)};
	CHECK(selection.isChecked(files[0]) && selection.isChecked(files[1]) && !selection.isChecked(files[2]));
	CHECK(selection.getMark(files) == Mark::All);
	CHECK((selection.getCheckedVersions(files) == Versions{"va", "vb"}));
	CHECK(selection.countChecked(files) == 2);

	selection.toggle(files[1]);
	selection.toggle(files[2]);
	CHECK(!selection.isChecked(files[1]) && !selection.isChecked(files[2]));
	CHECK(selection.getMark(files) == Mark::Some);

	// A new list: what is new is checked, and what was unchecked stays
	files = {file("a"), file("b"), file("c"), file("locked", true)};
	selection.update(files, false);
	CHECK(selection.isChecked(files[2]) && !selection.isChecked(files[1]));
	// A file that stops being blocked was never unchecked
	CHECK(selection.isChecked(file("locked")));

	// Missing from a cut list, it is not known that it left
	selection.update({file("a")}, true);
	CHECK(!selection.isChecked(files[1]));

	// A path that leaves the list is forgotten
	selection.update({file("a")}, false);
	CHECK(selection.isChecked(files[1]));

	// All or none, and only what can be checked
	selection.toggle(files[0]);
	selection.toggleAll(files);
	CHECK(selection.getMark(files) == Mark::All && !selection.isChecked(files[3]));
	selection.toggleAll(files);
	CHECK(selection.getMark(files) == Mark::None && selection.getCheckedVersions(files).empty());
	selection.toggleAll(files);
	CHECK(selection.getMark(files) == Mark::All);

	CHECK(selection.getMark({}) == Mark::None);
	CHECK(selection.getMark({file("x", true)}) == Mark::None);
}
