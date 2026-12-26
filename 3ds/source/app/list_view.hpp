#pragma once

#include <algorithm>

// Which item of a list is selected, and which ones are on screen
struct ListView
{
	static constexpr int VISIBLE_ROWS = 7;

	int count = 0;
	int selected = 0;
	int top = 0;

	void setCount(int newCount)
	{
		count = newCount;
		move(0);
	}

	void move(int rows)
	{
		selected = std::clamp(selected + rows, 0, std::max(count - 1, 0));
		top = std::clamp(top, selected - VISIBLE_ROWS + 1, selected);
		top = std::clamp(top, 0, std::max(count - VISIBLE_ROWS, 0));
	}
};
