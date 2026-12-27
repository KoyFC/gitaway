#include "check.hpp"
#include "release_gate.hpp"

void testReleaseGate()
{
	ReleaseGate gate;
	CHECK(!gate.isBlocked(true) && !gate.isBlocked(false));

	gate.lock();
	CHECK(gate.isBlocked(true));
	CHECK(gate.isBlocked(true));
	// The frame where it is released is not accepted either
	CHECK(gate.isBlocked(false));
	CHECK(!gate.isBlocked(true));

	gate.lock();
	CHECK(gate.isBlocked(false));
	CHECK(!gate.isBlocked(false));

	// The sticks are the bits from 24, and the buttons the ones below
	for (int bit = 0; bit < 32; bit++)
		CHECK((((1u << bit) & ~STICK_KEYS) != 0) == (bit < 24));
}
