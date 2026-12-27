#pragma once

#include <algorithm>

// The lists of the bottom screen, below its bar
constexpr float BAR_HEIGHT = 24.0f;
constexpr float ROW_HEIGHT = 26.0f;
constexpr float LIST_Y = BAR_HEIGHT + 4.0f;
// How much of a row, from the left edge, belongs to its box
constexpr float BOX_HIT_WIDTH = 32.0f;

// Which item of a list is selected, and which ones are on screen
struct ListView
{
	static constexpr int VISIBLE_ROWS = 7;

	// Less than VISIBLE_ROWS if something else takes space
	int rows = VISIBLE_ROWS;
	int count = 0;
	int selected = 0;
	int top = 0;

	void setCount(int newCount)
	{
		count = newCount;
		move(0);
	}

	void move(int distance)
	{
		selected = std::clamp(selected + distance, 0, std::max(count - 1, 0));
		top = std::clamp(top, selected - rows + 1, selected);
		top = std::clamp(top, 0, std::max(count - rows, 0));
	}
};

// The tabs of a repo take the place of the bar, each one half of the width
enum class Tab
{
	None,
	Changes,
	History,
};

constexpr float TAB_WIDTH = 160.0f;

inline Tab hitTab(float x, float y)
{
	if (y >= BAR_HEIGHT)
		return Tab::None;
	return x < TAB_WIDTH ? Tab::Changes : Tab::History;
}

enum class ListPart
{
	Nothing,
	// The row above the list, to check or uncheck everything
	Header,
	// The box of an item
	Box,
	Row,
};

struct ListHit
{
	ListPart part = ListPart::Nothing;
	// Only for Box and Row
	int index = 0;
};

// What is at that point. With boxes, the first row of the screen is the header.
inline ListHit hitList(const ListView& list, bool hasBoxes, float x, float y)
{
	if (list.count == 0 || y < LIST_Y)
		return {};
	int row = static_cast<int>((y - LIST_Y) / ROW_HEIGHT);
	if (hasBoxes && row-- == 0)
		return {ListPart::Header};
	const int index = list.top + row;
	if (row >= list.rows || index >= list.count)
		return {};
	return {hasBoxes && x < BOX_HIT_WIDTH ? ListPart::Box : ListPart::Row, index};
}
