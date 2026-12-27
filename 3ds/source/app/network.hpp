#pragma once

#include <cstdint>
#include <vector>

// The console services needed to use the network. Except init() and exit(), only
// the thread that makes the requests can use them.
namespace network {

// Before and after any other thread
void init();
void exit();

bool isWifiConnected();
// Does nothing if they are already started
bool startSockets();
// Where to send what is for every device of the local network. The sockets have to be
// started first. With the first number in the highest byte.
std::vector<uint32_t> getBroadcastAddresses();
// To start again from scratch after an error, as when the Wi-Fi was lost
void stopSockets();

} // namespace network
