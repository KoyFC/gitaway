#include "check.hpp"
#include "json_reader.hpp"

namespace {

// Returns "ERROR" if the text is not a valid JSON string
std::string readString(std::string_view json)
{
	JsonReader reader(json);
	std::string out;
	reader.readString(out);
	return reader.finish() ? out : "ERROR";
}

bool isValid(std::string_view json)
{
	JsonReader reader(json);
	reader.skipValue();
	return reader.finish();
}

} // namespace

void testJsonReader()
{
	CHECK(readString(R"("a\"b\\c\/d")") == "a\"b\\c/d");
	CHECK(readString(R"("\b\f\n\r\t")") == "\b\f\n\r\t");
	CHECK(readString(R"("\u001b\u00f1\u20AC")") == "\x1b\u00f1\u20ac");
	CHECK(readString(R"("\ud83d\ude00")") == "\U0001F600");
	CHECK(readString("\"\u00f1\U0001F600\"") == "\u00f1\U0001F600");
	CHECK(readString(R"("\u0000")") == std::string(1, '\0'));
	// Half of an emoji
	CHECK(readString(R"("\ud83dx")") == "\uFFFDx");
	CHECK(readString(R"("\ud83d\n")") == "\uFFFD\n");
	CHECK(readString(R"("\ude00")") == "\uFFFD");

	CHECK(readString(R"("abc)") == "ERROR");
	CHECK(readString(R"("abc\)") == "ERROR");
	CHECK(readString(R"("\u12")") == "ERROR");
	CHECK(readString(R"("\x41")") == "ERROR");
	CHECK(readString("\"a\nb\"") == "ERROR");
	CHECK(readString("") == "ERROR");

	CHECK(isValid(R"( { "a" : [ 1 , -2.5e+3 , true , false , null , "x" , {} , [] ] } )"));
	CHECK(!isValid(""));
	CHECK(!isValid("{"));
	CHECK(!isValid("[1,]"));
	CHECK(!isValid("[1 2]"));
	CHECK(!isValid("[,1]"));
	CHECK(!isValid(R"({"a"})"));
	CHECK(!isValid(R"({"a":1,})"));
	CHECK(!isValid(R"({a:1})"));
	CHECK(!isValid("[1}"));
	CHECK(!isValid("01"));
	CHECK(!isValid("1."));
	CHECK(!isValid("nul"));
	CHECK(!isValid("{} x"));

	CHECK(isValid(std::string(16, '[') + std::string(16, ']')));
	CHECK(!isValid(std::string(17, '[') + std::string(17, ']')));
	CHECK(!isValid(std::string(100000, '[')));

	JsonReader number("4294967295");
	CHECK(number.readUnsigned() == 4294967295u && number.finish());
	JsonReader tooBig("4294967296");
	tooBig.readUnsigned();
	CHECK(!tooBig.finish());
	JsonReader negative("-1");
	negative.readUnsigned();
	CHECK(!negative.finish());
}
