#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

enum class Language : uint8_t
{
	// Not highlighted
	None,
	C,
	CSharp,
	Java,
	Kotlin,
	JavaScript,
	Python,
	Go,
	Rust,
	Shell,
	Json,
	Yaml,
	Toml,
	Css,
	Sql,
	Makefile,
	CMake,
	Count,
};

enum class TokenKind : uint8_t
{
	Text,
	Keyword,
	String,
	Comment,
	Number,
};

// What a line leaves open for the next one. It has to fit in 4 bits of Patch::Line.
enum class SyntaxState : uint8_t
{
	Normal,
	BlockComment,
	Backtick,
	TripleDouble,
	TripleSingle,
};

// By the extension or the name of the file
Language getLanguage(std::string_view path);

// Goes forward through a line of code, only as far as it is asked to
class SyntaxScanner
{
public:
	// The code starts at start, and state is what the previous line left open
	SyntaxScanner(std::string_view line, size_t start, Language language, SyntaxState state);

	// The kind of the byte at offset. It can't be before the one of the last call.
	TokenKind getKind(size_t offset);
	// Reads the rest of the line, and returns what it leaves open
	SyntaxState finish();

private:
	// offset is the byte whose kind is wanted
	void readToken(size_t offset);
	void readQuote(char quote);
	void readWord(size_t offset);
	void open(std::string_view newClosing, TokenKind newKind, bool newHasEscapes);

	std::string_view line;
	size_t start;
	size_t pos;
	Language language;
	SyntaxState state;
	// Of the byte before pos
	TokenKind kind = TokenKind::Text;
	// What ends the string or comment that pos is in. Empty outside them.
	std::string_view closing;
	bool hasEscapes = false;
};
