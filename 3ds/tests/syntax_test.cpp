#include "check.hpp"
#include "diff_cache.hpp"
#include "syntax.hpp"

#include <string>
#include <vector>

namespace {

// One letter for each byte: "k" keyword, "s" string, "c" comment, "n" number and "." the rest
std::string paint(std::string_view code, Language language, SyntaxState state = SyntaxState::Normal)
{
	// Of the exact size, so that the sanitizers see a read after the end
	const std::vector<char> copy(code.begin(), code.end());
	SyntaxScanner scanner({copy.data(), copy.size()}, 0, language, state);
	std::string out;
	for (size_t i = 0; i < copy.size(); i++)
		out += ".kscn"[static_cast<size_t>(scanner.getKind(i))];
	return out;
}

SyntaxState leftOpen(std::string_view code, Language language, SyntaxState state = SyntaxState::Normal)
{
	return SyntaxScanner(code, 0, language, state).finish();
}

// The same for a line of a patch, without its first column
std::string paintLine(const Patch& patch, int index)
{
	const std::string_view line = patch.getLine(index);
	if (!patch.isHighlighted(index))
		return "";
	SyntaxScanner scanner(line, 1, patch.getLanguage(), patch.getState(index));
	std::string out;
	for (size_t i = 1; i < line.size(); i++)
		out += ".kscn"[static_cast<size_t>(scanner.getKind(i))];
	return out;
}

void testStrings()
{
	CHECK(paint("5'000 'a'", Language::C) == "nnnnn.sss");
	CHECK(paint("x = 1.5f;", Language::C) == "....nnnn.");
	CHECK(paint("16.dp", Language::Kotlin) == "nn...");
	CHECK(paint("0xAB'CD", Language::C) == "nnnnnnn");
	CHECK(leftOpen("auto n = 5'000; /*", Language::C) == SyntaxState::BlockComment);
	CHECK(paint("fn f<'a>(x: &'a str)", Language::Rust) == "kk..............kkk.");
	CHECK(paint("'a' '\\'' '\u00f1' 1", Language::Rust) == "sss.ssss.ssss.n");
	CHECK(paint("\"a\\\"b\\\\\" 1", Language::C) == "ssssssss.n");
	CHECK(paint("\"ab", Language::C) == "sss");
	CHECK(leftOpen("\"ab", Language::C) == SyntaxState::Normal);
	CHECK(leftOpen("\"ab\\", Language::C) == SyntaxState::Normal);
	CHECK(paint("'a\\' 1", Language::Shell) == "ssss.n");
	CHECK(paint("don\\'t 1", Language::Shell) == ".......n");
	CHECK(leftOpen("`a", Language::Shell) == SyntaxState::Normal);
	CHECK(leftOpen("`a", Language::Sql) == SyntaxState::Normal);
	CHECK(leftOpen("`a", Language::JavaScript) == SyntaxState::Backtick);
	CHECK(leftOpen("`a", Language::Go) == SyntaxState::Backtick);
}

void testComments()
{
	for (const Language language : {Language::Shell, Language::Yaml})
	{
		CHECK(paint("a#b $# ${#x}", language).find('c') == std::string::npos);
		CHECK(paint("# x", language) == "ccc");
		CHECK(paint("a #b", language) == "..cc");
	}
	CHECK(paint("a: don't # x", Language::Yaml) == ".........ccc");
	CHECK(paint("a: 'b' # x", Language::Yaml) == "...sss.ccc");
	CHECK(paint("a /* b */ 1", Language::C) == "..ccccccc.n");
	CHECK(paint("/*/ 1", Language::C) == "ccccc");
	CHECK(paint("#[[ a ]] set # b", Language::CMake) == "cccccccc.kkk.ccc");
	CHECK(paint("-- a", Language::Sql) == "cccc");

	// "+" is not part of the code
	Patch patch;
	patch.set("@@\n+# x", Language::Shell);
	CHECK(paintLine(patch, 1) == "ccc");
}

void testSeveralLines()
{
	CHECK(leftOpen("/* a", Language::C) == SyntaxState::BlockComment);
	CHECK(paint("b */ int", Language::C, SyntaxState::BlockComment) == "cccc.kkk");
	CHECK(leftOpen("b */ int", Language::C, SyntaxState::BlockComment) == SyntaxState::Normal);
	CHECK(leftOpen("x = `a", Language::JavaScript) == SyntaxState::Backtick);
	CHECK(paint("b\\`` + 1", Language::JavaScript, SyntaxState::Backtick) == "ssss...n");
	CHECK(leftOpen("x = \"\"\"a", Language::Python) == SyntaxState::TripleDouble);
	CHECK(leftOpen("a \" b", Language::Python, SyntaxState::TripleDouble) == SyntaxState::TripleDouble);
	CHECK(paint("b\"\"\" or 1", Language::Python, SyntaxState::TripleDouble) == "ssss.kk.n");
	CHECK(leftOpen("'''", Language::Toml) == SyntaxState::TripleSingle);
	CHECK(paint("''' 1", Language::Python, SyntaxState::TripleSingle) == "sss.n");
	CHECK(paint("\"\" 1", Language::Python) == "ss.n");
	CHECK(leftOpen("\"\" 1", Language::Python) == SyntaxState::Normal);
	// Without escapes
	CHECK(leftOpen("\\\"\"\"", Language::Kotlin, SyntaxState::TripleDouble) == SyntaxState::Normal);
}

void testWords()
{
	CHECK(paint("int integer a_if if2", Language::C) == "kkk.................");
	CHECK(paint("#include <a>", Language::C) == "kkkkkkkk....");
	CHECK(paint("x1 a2b 3", Language::C) == ".......n");
	CHECK(paint("SeLeCt x FROM t", Language::Sql) == "kkkkkk...kkkk..");
	CHECK(paint("Int", Language::C) == "...");
	CHECK(paint("a\u00f1o1 if", Language::Python) == "......kk");
	CHECK(paint("\u00f1 = \"\u00f1\" # \u00f1", Language::Python) == ".....ssss.cccc");
	CHECK(paint("a-if: true", Language::Yaml) == "......kkkk");
	CHECK(paint(std::string(100, 'a'), Language::C) == std::string(100, '.'));
}

void testPatchStates()
{
	Patch patch;
	patch.set("@@\n-/* old\n+int a;\n int b;\n-*/\n+int c;\n@@\n /* x\n\\ No newline\n\n y */ 1\n+/*\n@@\n+2", Language::C);
	CHECK(paintLine(patch, 1) == "cccccc");
	CHECK(paintLine(patch, 2) == "kkk...");
	// In the new file it is not in the comment
	CHECK(paintLine(patch, 3) == "kkk...");
	CHECK(paintLine(patch, 4) == "cc");
	CHECK(paintLine(patch, 5) == "kkk...");
	CHECK(!patch.isHighlighted(6) && !patch.isHighlighted(8) && !patch.isHighlighted(9));
	// Neither a note nor an empty line closes it
	CHECK(paintLine(patch, 10) == "cccc.n");
	CHECK(paintLine(patch, 13) == "n");

	// Cut by the server, and with no final newline
	patch.set("@@\n+x = \"abc\n+1 /* a\n+b", Language::C);
	CHECK(paintLine(patch, 2) == "n.cccc" && paintLine(patch, 3) == "c");

	patch.set("+a\n\n+b", Language::C);
	CHECK(patch.getLineCount() == 3 && paintLine(patch, 1).empty());
	patch.set("+if");
	CHECK(!patch.isHighlighted(0));
	patch.set("+if", Language::C);
	patch.clear();
	CHECK(patch.getLanguage() == Language::None);

	const std::string longLine = "+" + std::string(512 * 1024, 'x');
	patch.set(longLine, Language::C);
	CHECK(patch.getLine(0).size() == longLine.size());
}

// As with side scroll, where the first bytes are not asked for
void testJumps()
{
	const std::string_view line = "+if (x == \"a\\\"b\") /* c */ return 10;";
	for (size_t first = 1; first < line.size(); first++)
	{
		SyntaxScanner all(line, 1, Language::C, SyntaxState::Normal);
		SyntaxScanner jumped(line, 1, Language::C, SyntaxState::Normal);
		for (size_t i = 1; i < line.size(); i++)
		{
			const TokenKind kind = all.getKind(i);
			if (i >= first)
				CHECK(jumped.getKind(i) == kind);
		}
	}

	CellReader reader("+\t\u00f1\r");
	Cell cell;
	std::vector<uint32_t> offsets;
	while (reader.next(cell))
		offsets.push_back(cell.offset);
	CHECK((offsets == std::vector<uint32_t>{0, 2, 4, 4}));
}

void testLanguages()
{
	CHECK(getLanguage("a.cpp") == Language::C && getLanguage("A.HPP") == Language::C);
	CHECK(getLanguage("src/a.test.TS") == Language::JavaScript);
	CHECK(getLanguage("Makefile") == Language::Makefile && getLanguage("a/b/CMakeLists.txt") == Language::CMake);
	CHECK(getLanguage("home/.bashrc") == Language::Shell);
	CHECK(getLanguage("v1.2/Dockerfile") == Language::None && getLanguage("a.py/readme") == Language::None);
	CHECK(getLanguage("a.md") == Language::None && getLanguage("c") == Language::None);
	CHECK(getLanguage("a.") == Language::None && getLanguage("") == Language::None);

	LoadedDiff loaded;
	FileDiff diff;
	diff.path = "a.py";
	diff.patch = "@@\n+pass";
	loaded.setContent(std::move(diff), "");
	loaded.key.target = "a";
	DiffCache cache;
	cache.put(std::move(loaded));
	const std::optional<LoadedDiff> taken = cache.take("a");
	CHECK(taken && taken->patch.getLanguage() == Language::Python && paintLine(taken->patch, 1) == "kkkk");
}

} // namespace

void testSyntax()
{
	testStrings();
	testComments();
	testSeveralLines();
	testWords();
	testPatchStates();
	testJumps();
	testLanguages();
}
