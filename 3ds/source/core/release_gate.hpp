#pragma once

#include <cstdint>

// The directions of the circle pad and of the C-stick, as libctru gives them with the
// buttons. A drifting one would never be released, and would block every button.
constexpr uint32_t STICK_KEYS = 0xFF00'0000;

// Keeps a press that was meant for something else from reaching what appears next:
// once locked, nothing is accepted until everything has been released.
class ReleaseGate
{
public:
	void lock() { isLocked = true; }

	// Once per frame. The frame where everything is released is still blocked.
	bool isBlocked(bool isAnythingHeld)
	{
		const bool result = isLocked;
		isLocked = isLocked && isAnythingHeld;
		return result;
	}

private:
	bool isLocked = false;
};
