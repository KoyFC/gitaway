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
}
