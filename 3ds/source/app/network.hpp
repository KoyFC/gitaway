#pragma once

// The console services needed to use the network. Except init() and exit(), only
// the thread that makes the requests can use them.
namespace network {

// Before and after any other thread
void init();
void exit();

bool isWifiConnected();
// Does nothing if they are already started
bool startSockets();
// To start again from scratch after an error, as when the Wi-Fi was lost
void stopSockets();

} // namespace network
