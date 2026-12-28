#pragma once

#include <3ds.h>

#include <cstdint>

// Milliseconds that the console has been awake. Unlike its clock, this can't be
// changed, and it stops while it sleeps.
inline uint64_t getTimeMs()
{
	return svcGetSystemTick() / static_cast<uint64_t>(CPU_TICKS_PER_MSEC);
}
