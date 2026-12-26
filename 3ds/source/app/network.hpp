#pragma once

// The console services needed to use sockets
namespace network {

void init();
void exit();

bool isWifiConnected();
// Does nothing if they are already started
bool startSockets();
// To start again from scratch after an error, as when the Wi-Fi was lost
void stopSockets();

} // namespace network
