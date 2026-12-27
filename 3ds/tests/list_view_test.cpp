#include "check.hpp"
#include "list_view.hpp"

namespace {

bool isHit(const ListView& list, bool hasBoxes, float x, float y, ListPart part, int index = 0)
{
	const ListHit hit = hitList(list, hasBoxes, x, y);
	return hit.part == part && hit.index == index;
}

} // namespace

void testListView()
{
	ListView list;
	list.setCount(20);
	list.move(7);
	CHECK(list.selected == 7 && list.top == 1);

	ListView shorter;
	shorter.rows = 6;
	shorter.setCount(20);
	shorter.move(6);
	CHECK(shorter.selected == 6 && shorter.top == 1);
	shorter.move(100);
	CHECK(shorter.selected == 19 && shorter.top == 14);

	// Without boxes, seven rows of 26 pixels from 28
	CHECK(isHit(list, false, 5.0f, 27.0f, ListPart::Nothing));
	CHECK(isHit(list, false, 5.0f, 28.0f, ListPart::Row, 1));
	CHECK(isHit(list, false, 200.0f, 209.0f, ListPart::Row, 7));
	CHECK(isHit(list, false, 200.0f, 210.0f, ListPart::Nothing));

	// With them, the header takes the first row
	CHECK(isHit(shorter, true, 5.0f, 28.0f, ListPart::Header));
	CHECK(isHit(shorter, true, 300.0f, 53.0f, ListPart::Header));
	CHECK(isHit(shorter, true, 0.0f, 54.0f, ListPart::Box, 14));
	CHECK(isHit(shorter, true, 31.0f, 54.0f, ListPart::Box, 14));
	CHECK(isHit(shorter, true, 32.0f, 54.0f, ListPart::Row, 14));
	CHECK(isHit(shorter, true, 100.0f, 209.0f, ListPart::Row, 19));
	CHECK(isHit(shorter, true, 100.0f, 210.0f, ListPart::Nothing));

	ListView two;
	two.rows = 6;
	two.setCount(2);
	CHECK(isHit(two, true, 5.0f, 80.0f, ListPart::Box, 1));
	CHECK(isHit(two, true, 5.0f, 106.0f, ListPart::Nothing));
	CHECK(isHit(ListView{}, true, 5.0f, 28.0f, ListPart::Nothing));

	CHECK(hitTab(0.0f, 0.0f) == Tab::Changes && hitTab(159.0f, 23.0f) == Tab::Changes);
	CHECK(hitTab(160.0f, 0.0f) == Tab::History && hitTab(319.0f, 23.0f) == Tab::History);
	CHECK(hitTab(10.0f, BAR_HEIGHT) == Tab::None);
}
