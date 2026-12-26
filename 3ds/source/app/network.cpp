#include "network.hpp"

#include <3ds.h>

#include <cstdlib>
#include <malloc.h>

namespace network {

namespace {

constexpr size_t SOCKET_MEMORY_ALIGNMENT = 0x1000;
constexpr size_t SOCKET_MEMORY_BYTES = 0x100000;
constexpr u32 AC_CONNECTED = 3;

bool isAcReady = false;
bool isSslReady = false;
u32* socketMemory = nullptr;

} // namespace

void init()
{
	isAcReady = R_SUCCEEDED(acInit());
	// For the random numbers. Kept open, because several threads use it at once.
	isSslReady = R_SUCCEEDED(sslcInit(0));
}

void exit()
{
	stopSockets();
	if (isSslReady)
		sslcExit();
	if (isAcReady)
		acExit();
}

bool isWifiConnected()
{
	u32 status = 0;
	// If the console can't tell, try anyway: the request will fail with its own message
	if (!isAcReady || R_FAILED(ACU_GetStatus(&status)))
		return true;
	return status == AC_CONNECTED;
}

bool startSockets()
{
	if (socketMemory)
		return true;

	socketMemory = static_cast<u32*>(memalign(SOCKET_MEMORY_ALIGNMENT, SOCKET_MEMORY_BYTES));
	if (!socketMemory)
		return false;
	if (R_FAILED(socInit(socketMemory, SOCKET_MEMORY_BYTES)))
	{
		free(socketMemory);
		socketMemory = nullptr;
		return false;
	}
	return true;
}

void stopSockets()
{
	if (!socketMemory)
		return;
	socExit();
	free(socketMemory);
	socketMemory = nullptr;
}

} // namespace network
