#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

enum class PatchLineType : uint8_t
{
	Context,
	Added,
	Removed,
	// "@@ -1,3 +1,4 @@"
	Hunk,
	// "\ No newline at end of file"
	Note,
};

// A character placed on the grid of the code view
struct Cell
{
	uint32_t character;
	int column;
	int width;
};

// Goes through the characters of a line in order, giving their place on the grid.
// Tabs become spaces, and control characters are shown like git does ("^M").
class CellReader
{
public:
	explicit CellReader(std::string_view line) : p(line.data()), end(line.data() + line.size()) {}

	// Returns false at the end of the line
	bool next(Cell& cell);
	// How many columns have been read
	int getColumn() const { return column; }

private:
	const char* p;
	const char* end;
	int column = 0;
	// The second half of a control character
	uint32_t pending = 0;
};

// The patch is stored once, and the lines only say where they are in it
class Patch
{
public:
	void set(std::string newText);
	void clear() { set({}); }

	int getLineCount() const { return static_cast<int>(lines.size()); }
	std::string_view getLine(int index) const;
	PatchLineType getType(int index) const { return lines[static_cast<size_t>(index)].type; }
	// The width of the longest line
	int getColumnCount() const { return columnCount; }
	// The memory that it takes
	size_t getBytes() const { return text.capacity() + lines.capacity() * sizeof(Line); }

private:
	struct Line
	{
		uint32_t start;
		uint32_t size : 24;
		PatchLineType type;
	};

	std::string text;
	std::vector<Line> lines;
	int columnCount = 0;
};
