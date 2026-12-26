#pragma once

#include "stream.hpp"

#include <cstdint>

// An unencrypted connection. Only for the local network, if the config allows it.
class SocketStream : public Stream
{
public:
	SocketStream() = default;
	SocketStream(const SocketStream&) = delete;
	SocketStream& operator=(const SocketStream&) = delete;
	~SocketStream() override;

	// Starts to connect. Done is not returned until isConnected() does it.
	bool start(uint32_t address, uint16_t port);
	StreamResult isConnected();
	// The errno of start()
	int getError() const { return error; }

	StreamResult read(char* data, size_t size) override;
	StreamResult write(const char* data, size_t size) override;

private:
	int socketFd = -1;
	int error = 0;
};
