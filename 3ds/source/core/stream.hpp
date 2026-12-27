#pragma once

#include <cstddef>

struct StreamResult
{
	enum class State
	{
		// At least one byte
		Done,
		// Nothing can be done yet: try again later
		Pending,
		// The other side closed the connection
		Closed,
		// See code
		Failed,
	};

	State state;
	size_t bytes = 0;
	int code = 0;
};

// A connection that is already open, to the right server. Its calls never block.
class Stream
{
public:
	virtual ~Stream() = default;
	virtual StreamResult read(char* data, size_t size) = 0;
	virtual StreamResult write(const char* data, size_t size) = 0;
	// false if a write that returns Pending may have taken the bytes anyway. When it is
	// true, the same bytes have to be written again, and they are not sent twice.
	virtual bool isPendingWriteEmpty() const { return true; }
};
