#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

// Reads a JSON text in order, without building a tree in memory:
//
//   reader.enterObject();
//   while (reader.nextKey(key))
//       if (key == "name") reader.readString(name);
//       else reader.skipValue();
//
// After the first error every call does nothing, so it is enough to check
// finish() at the end.
class JsonReader
{
public:
	explicit JsonReader(std::string_view text) : p(text.data()), end(text.data() + text.size()) {}

	void enterObject() { enter('{'); }
	// Returns false at the end of the object. Otherwise, its value must be read or skipped.
	bool nextKey(std::string& key);

	void enterArray() { enter('['); }
	// Returns false at the end of the array. Otherwise, the item must be read or skipped.
	bool nextItem() { return next(']'); }

	void readString(std::string& out);
	bool readBool();
	uint32_t readUnsigned();
	// Only reads the value if it is null
	bool readNull();
	void skipValue();

	// true if there were no errors and nothing is left
	bool finish();
	// Also for what is valid JSON, but not what was expected
	void fail() { failed = true; }

private:
	static constexpr int MAX_DEPTH = 16;

	void enter(char open);
	bool next(char close);
	void skipSpaces();
	bool consume(char expected);
	bool consumeWord(std::string_view word);
	void skipNumber();
	bool readHex4(uint32_t& out);
	void readEscape(std::string& out);

	const char* p;
	const char* end;
	bool failed = false;
	int depth = 0;
	// Whether nothing has been read yet in each open object or array
	bool isFirst[MAX_DEPTH] = {};
};
