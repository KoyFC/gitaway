#include "syntax.hpp"

#include "utf8.hpp"

#include <algorithm>
#include <iterator>

namespace {

struct Rules
{
	// Extensions and whole names, with a space around each one
	std::string_view files = {};
	// Also with spaces around them
	std::string_view keywords = {};
	std::string_view lineComment = {};
	std::string_view blockStart = {};
	std::string_view blockEnd = {};
	std::string_view quotes = {};
	// The quotes where "\" escapes
	std::string_view escaped = {};
	// The quotes that, written three times, open a string of several lines
	std::string_view triples = {};
	// Besides letters, digits and "_". "-" can't start a word.
	std::string_view wordChars = {};
	bool hasRawTriples = false;
	bool ignoresCase = false;
	// "a#b" and "$#" are not comments
	bool commentNeedsSpace = false;
	// The apostrophe of "don't" in a plain value opens nothing
	bool quoteNeedsSpace = false;
	// 5'000
	bool hasDigitQuotes = false;
	// 'a is not the start of a string
	bool hasLifetimes = false;
	// A string between backticks can have several lines
	bool hasLongBackticks = false;
};

// In the order of Language
constexpr Rules RULES[] = {
	{},
	{.files = " .c .h .cc .cpp .cxx .hpp .hh .hxx .inl .ino ",
		.keywords = " alignas alignof auto bool break case catch char char8_t class concept const consteval constexpr"
			" constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast"
			" else enum explicit export extern false final float for friend goto if inline int long mutable namespace"
			" new noexcept nullptr operator override private protected public register reinterpret_cast requires"
			" return short signed sizeof static static_assert static_cast struct switch template this thread_local"
			" throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while NULL"
			" #include #define #undef #if #ifdef #ifndef #elif #else #endif #pragma #error ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'",
		.wordChars = "#", .hasDigitQuotes = true},
	{.files = " .cs ",
		.keywords = " abstract as async await base bool break byte case catch char checked class const continue"
			" decimal default delegate do double else enum event explicit extern false finally fixed float for"
			" foreach get goto if implicit in init int interface internal is lock long namespace new null object"
			" operator out override params private protected public readonly record ref return sbyte sealed set"
			" short sizeof static string struct switch this throw true try typeof uint ulong unchecked unsafe"
			" ushort using var virtual void volatile when where while yield ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'",
		.triples = "\"", .hasRawTriples = true},
	{.files = " .java ",
		.keywords = " abstract assert boolean break byte case catch char class const continue default do double"
			" else enum extends false final finally float for goto if implements import instanceof int interface"
			" long native new null package permits private protected public record return sealed short static"
			" strictfp super switch synchronized this throw throws transient true try var void volatile while yield ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'",
		.triples = "\"", .wordChars = "$"},
	{.files = " .kt .kts ",
		.keywords = " abstract actual as break by catch class companion const constructor continue data do else enum"
			" expect false final finally for fun if import in init inline interface internal is lateinit null object"
			" open operator out override package private protected public return sealed super suspend this throw"
			" true try typealias val var vararg when where while ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'",
		.triples = "\"", .hasRawTriples = true},
	{.files = " .js .jsx .mjs .cjs .ts .tsx .mts .cts ",
		.keywords = " abstract any as async await boolean break case catch class const continue debugger declare"
			" default delete do else enum export extends false finally for from function get if implements import"
			" in infer instanceof interface keyof let namespace never new null number of private protected public"
			" readonly return satisfies set static string super switch this throw true try type typeof undefined"
			" unknown var void while yield ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'`", .escaped = "\"'`",
		.wordChars = "$", .hasLongBackticks = true},
	{.files = " .py .pyi ",
		.keywords = " and as assert async await break case class continue def del elif else except False finally for"
			" from global if import in is lambda match None nonlocal not or pass raise return self True try while"
			" with yield ",
		.lineComment = "#", .quotes = "\"'", .escaped = "\"'", .triples = "\"'"},
	{.files = " .go ",
		.keywords = " any bool break byte case chan const continue default defer else error fallthrough false float32"
			" float64 for func go goto if import int int32 int64 interface iota map nil package range return rune"
			" select string struct switch true type uint uint8 uint32 uint64 var ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'`", .escaped = "\"'",
		.hasLongBackticks = true},
	{.files = " .rs ",
		.keywords = " as async await bool break char const continue crate dyn else enum extern false f32 f64 fn for"
			" i8 i16 i32 i64 if impl in isize let loop match mod move mut pub ref return Self self static str struct"
			" super trait true type u8 u16 u32 u64 unsafe use usize where while ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'",
		.hasLifetimes = true},
	{.files = " .sh .bash .zsh .bashrc .zshrc .profile ",
		.keywords = " break case continue do done elif else esac exit export fi for function if in local readonly"
			" return select set shift source then trap unset until while ",
		.lineComment = "#", .quotes = "\"'`", .escaped = "\"`", .wordChars = "-$", .commentNeedsSpace = true},
	{.files = " .json .jsonc ", .keywords = " true false null ",
		.lineComment = "//", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"", .escaped = "\""},
	{.files = " .yml .yaml ", .keywords = " true false null ",
		.lineComment = "#", .quotes = "\"'", .escaped = "\"", .wordChars = "-", .commentNeedsSpace = true,
		.quoteNeedsSpace = true},
	{.files = " .toml ", .keywords = " true false ",
		.lineComment = "#", .quotes = "\"'", .escaped = "\"", .triples = "\"'", .wordChars = "-"},
	{.files = " .css ",
		.keywords = " @charset @container @font-face @import @keyframes @layer @media @supports !important auto"
			" inherit initial none unset ",
		.blockStart = "/*", .blockEnd = "*/", .quotes = "\"'", .escaped = "\"'", .wordChars = "-@!"},
	{.files = " .sql ",
		.keywords = " add all alter and as asc begin between by case check column commit constraint create cross"
			" database default delete desc distinct drop else end exists foreign from full group having if in index"
			" inner insert into is join key left like limit not null offset on or order outer primary references"
			" right rollback select set table then transaction trigger union unique update values view when where"
			" with int integer text varchar boolean date timestamp true false ",
		.lineComment = "--", .blockStart = "/*", .blockEnd = "*/", .quotes = "\"'`", .ignoresCase = true},
	{.files = " .mk Makefile makefile GNUmakefile ",
		.keywords = " define else endef endif export ifdef ifeq ifndef ifneq include override unexport vpath ",
		.lineComment = "#", .quotes = "\"'", .escaped = "\"", .wordChars = "-"},
	{.files = " .cmake CMakeLists.txt ",
		.keywords = " add_compile_options add_executable add_library add_subdirectory cmake_minimum_required else"
			" elseif endforeach endfunction endif endmacro endwhile find_package foreach function if include"
			" install macro message option project return set target_compile_definitions target_compile_features"
			" target_include_directories target_link_libraries while ",
		.lineComment = "#", .blockStart = "#[[", .blockEnd = "]]", .quotes = "\"", .escaped = "\"",
		.wordChars = "-", .ignoresCase = true},
};
static_assert(std::size(RULES) == static_cast<size_t>(Language::Count));

constexpr size_t MAX_WORD = 32;

const Rules& getRules(Language language)
{
	return RULES[static_cast<size_t>(language)];
}

bool isDigit(char c)
{
	return c >= '0' && c <= '9';
}

// Bytes of UTF-8 count as letters, so that "año1" is one word
bool isAlphanumeric(char c)
{
	return isDigit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
		|| static_cast<unsigned char>(c) >= 0x80;
}

char toLower(char c)
{
	return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c;
}

// Whether the list, which has spaces around each entry, has this one
bool hasEntry(std::string_view list, std::string_view entry)
{
	for (size_t found = list.find(entry); found != std::string_view::npos; found = list.find(entry, found + 1))
	{
		if (found > 0 && list[found - 1] == ' ' && found + entry.size() < list.size() && list[found + entry.size()] == ' ')
			return true;
	}
	return false;
}

// 'x' or '\n', and not the 'a of a lifetime
bool isCharLiteral(std::string_view text)
{
	if (text.size() < 3)
		return false;
	if (text[1] == '\\')
		return true;
	const char* p = text.data() + 1;
	const char* end = text.data() + text.size();
	decodeUtf8(p, end);
	return p < end && *p == '\'';
}

} // namespace

Language getLanguage(std::string_view path)
{
	const std::string_view name = path.substr(path.find_last_of('/') + 1);
	const size_t dot = name.find_last_of('.');
	char lowered[MAX_WORD];
	std::string_view extension;
	if (dot != std::string_view::npos && name.size() - dot <= MAX_WORD)
	{
		std::transform(name.begin() + static_cast<std::ptrdiff_t>(dot), name.end(), lowered, toLower);
		extension = {lowered, name.size() - dot};
	}

	for (size_t i = 1; i < std::size(RULES); i++)
	{
		if (hasEntry(RULES[i].files, name) || (!extension.empty() && hasEntry(RULES[i].files, extension)))
			return static_cast<Language>(i);
	}
	return Language::None;
}

SyntaxScanner::SyntaxScanner(std::string_view line, size_t start, Language language, SyntaxState state)
	: line(line), start(start), pos(start), language(language), state(state)
{
	const Rules& rules = getRules(language);
	switch (state)
	{
	case SyntaxState::Normal:
		break;
	case SyntaxState::BlockComment:
		open(rules.blockEnd, TokenKind::Comment, false);
		break;
	case SyntaxState::Backtick:
		open("`", TokenKind::String, rules.escaped.find('`') != std::string_view::npos);
		break;
	case SyntaxState::TripleDouble:
		open("\"\"\"", TokenKind::String, !rules.hasRawTriples);
		break;
	case SyntaxState::TripleSingle:
		open("'''", TokenKind::String, rules.escaped.find('\'') != std::string_view::npos);
		break;
	}
}

TokenKind SyntaxScanner::getKind(size_t offset)
{
	while (pos <= offset && pos < line.size())
		readToken(offset);
	return kind;
}

SyntaxState SyntaxScanner::finish()
{
	while (pos < line.size())
		readToken(std::string_view::npos);
	return state;
}

void SyntaxScanner::open(std::string_view newClosing, TokenKind newKind, bool newHasEscapes)
{
	closing = newClosing;
	kind = newKind;
	hasEscapes = newHasEscapes;
}

// Reads a whole word or number, but only one step of a string or comment, so
// that a long one is not read further than needed
void SyntaxScanner::readToken(size_t offset)
{
	const std::string_view rest = line.substr(pos);
	const char c = rest[0];
	if (!closing.empty())
	{
		if (hasEscapes && c == '\\')
		{
			pos += 2;
		}
		else if (rest.starts_with(closing))
		{
			pos += closing.size();
			closing = {};
			state = SyntaxState::Normal;
		}
		else
		{
			pos++;
		}
		return;
	}

	const Rules& rules = getRules(language);
	const char before = pos == start ? ' ' : line[pos - 1];
	// Before the line comment, because "#[[" also starts with "#"
	if (!rules.blockStart.empty() && rest.starts_with(rules.blockStart))
	{
		state = SyntaxState::BlockComment;
		open(rules.blockEnd, TokenKind::Comment, false);
		pos += rules.blockStart.size();
	}
	else if (!rules.lineComment.empty() && rest.starts_with(rules.lineComment)
		&& (!rules.commentNeedsSpace || std::string_view(" \t;&|()").find(before) != std::string_view::npos))
	{
		kind = TokenKind::Comment;
		pos = line.size();
	}
	else if (rules.quotes.find(c) != std::string_view::npos
		&& (!rules.quoteNeedsSpace || std::string_view(" \t[{,:'").find(before) != std::string_view::npos)
		&& (!rules.hasLifetimes || c != '\'' || isCharLiteral(rest)))
	{
		readQuote(c);
	}
	else if (isDigit(c))
	{
		kind = TokenKind::Number;
		for (pos++; pos < line.size(); pos++)
		{
			const char next = pos + 1 < line.size() ? line[pos + 1] : ' ';
			// Not the "." of "16.dp", but the "'" of 0xAB'CD
			const bool isInside = (line[pos] == '.' && isDigit(next))
				|| (line[pos] == '\'' && rules.hasDigitQuotes && isAlphanumeric(next));
			if (!isAlphanumeric(line[pos]) && !isInside)
				break;
		}
	}
	else if (isAlphanumeric(c) || (c != '-' && rules.wordChars.find(c) != std::string_view::npos))
	{
		readWord(offset);
	}
	else
	{
		kind = TokenKind::Text;
		// An escaped quote or "#" opens nothing
		pos += c == '\\' ? 2 : 1;
	}
}

void SyntaxScanner::readQuote(char quote)
{
	const Rules& rules = getRules(language);
	const bool isEscaped = rules.escaped.find(quote) != std::string_view::npos;
	const std::string_view triple = quote == '"' ? "\"\"\"" : "'''";
	if (rules.triples.find(quote) != std::string_view::npos && line.substr(pos).starts_with(triple))
	{
		state = quote == '"' ? SyntaxState::TripleDouble : SyntaxState::TripleSingle;
		open(triple, TokenKind::String, isEscaped && !rules.hasRawTriples);
		pos += triple.size();
		return;
	}
	if (quote == '`' && rules.hasLongBackticks)
		state = SyntaxState::Backtick;
	// The other strings end with the line
	open(quote == '"' ? "\"" : quote == '\'' ? "'" : "`", TokenKind::String, isEscaped);
	pos++;
}

void SyntaxScanner::readWord(size_t offset)
{
	const Rules& rules = getRules(language);
	const size_t begin = pos;
	for (pos++; pos < line.size(); pos++)
	{
		if (!isAlphanumeric(line[pos]) && rules.wordChars.find(line[pos]) == std::string_view::npos)
			break;
	}

	kind = TokenKind::Text;
	const size_t size = pos - begin;
	// The keywords are not searched for words that end before the asked byte
	if (pos <= offset || size > MAX_WORD)
		return;
	char word[MAX_WORD];
	std::string_view text = line.substr(begin, size);
	if (rules.ignoresCase)
	{
		std::transform(text.begin(), text.end(), word, toLower);
		text = {word, size};
	}
	if (hasEntry(rules.keywords, text))
		kind = TokenKind::Keyword;
}
