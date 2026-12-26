#include "check.hpp"
#include "patch.hpp"
#include "utf8.hpp"

namespace {

// The line as it is seen on the grid, with "_" for the second half of wide characters
std::string draw(std::string_view line)
{
	std::string out;
	CellReader reader(line);
	Cell cell;
	int column = 0;
	while (reader.next(cell))
	{
		for (; column < cell.column; column++)
			out += ' ';
		appendUtf8(out, cell.character);
		for (column++; column < cell.column + cell.width; column++)
			out += '_';
	}
	return out;
}

void testLines()
{
	Patch patch;
	patch.set("@@ -1,2 +1,2 @@ x\n one\r\n---\n+++ two\n\\ No newline at end of file\n");
	CHECK(patch.getLineCount() == 5);
	CHECK(patch.getType(0) == PatchLineType::Hunk);
	CHECK(patch.getType(1) == PatchLineType::Context && patch.getLine(1) == " one");
	CHECK(patch.getType(2) == PatchLineType::Removed && patch.getLine(2) == "---");
	CHECK(patch.getType(3) == PatchLineType::Added && patch.getLine(3) == "+++ two");
	CHECK(patch.getType(4) == PatchLineType::Note);
	CHECK(patch.getColumnCount() == 27);

	patch.set("+a\n\n+b");
	CHECK(patch.getLineCount() == 3 && patch.getLine(1).empty() && patch.getLine(2) == "+b");
	patch.set("-a\r\n+a\n");
	CHECK(patch.getLine(0) == "-a\r" && patch.getLine(1) == "+a");
	patch.clear();
	CHECK(patch.getLineCount() == 0 && patch.getColumnCount() == 0);

	std::string shortLines;
	for (int i = 0; i < 32768; i++)
		shortLines += "+\n";
	patch.set(shortLines);
	CHECK(patch.getLineCount() == 32768);
}

void testCells()
{
	CHECK(draw("+abc") == "+abc");
	// The code after the "+" starts at the first tab stop
	CHECK(draw("+\tx") == "+    x");
	CHECK(draw("+a\tx") == "+a   x");
	CHECK(draw("+abcd\tx") == "+abcd    x");
	CHECK(draw("+\u00f1\u20ac") == "+\u00f1\u20ac");
	CHECK(draw("+\u65e5x") == "+\u65e5_x");
	CHECK(draw("+a\r") == "+a^M");
	CHECK(draw("+\x1b[0m") == "+^[[0m");
	CHECK(draw("+e\u0301x") == "+ex");
	// It would change the direction of the text
	CHECK(draw("+\u202ex") == "+\uFFFDx");
	CHECK(draw("+\xff\xc3") == "+\uFFFD\uFFFD");
	CHECK(draw("+\xc0\xafx") == "+\uFFFD\uFFFDx");
}

} // namespace

void testPatch()
{
	testLines();
	testCells();
}
