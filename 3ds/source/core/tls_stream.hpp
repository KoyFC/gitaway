#pragma once

#include "lan_secrets.hpp"
#include "stream.hpp"

#include <mbedtls/ssl.h>

// TLS 1.2 with ECDHE-PSK over another stream, for the local network: the other end has
// to prove that it has the PSK that comes from the device key, before anything is sent.
class TlsStream : public Stream
{
public:
	TlsStream();
	TlsStream(const TlsStream&) = delete;
	TlsStream& operator=(const TlsStream&) = delete;
	~TlsStream() override;

	// Only once. The transport has to live as long as this. false if it could not start.
	bool start(Stream& transport, const lan::Secret& keyHash);
	// Call it until it is not Pending. read and write only work after Done.
	StreamResult handshake();

	StreamResult read(char* data, size_t size) override;
	StreamResult write(const char* data, size_t size) override;

private:
	static int sendBytes(void* context, const unsigned char* data, size_t size);
	static int receiveBytes(void* context, unsigned char* data, size_t size);
	// Keeps the context from being used again after an error
	StreamResult end(int result);

	mbedtls_ssl_config config;
	mbedtls_ssl_context ssl;
	Stream* transport = nullptr;
	// The code of the transport, if it is what failed
	int transportCode = 0;
	bool isEstablished = false;
	// Not Pending once nothing else can be done
	StreamResult ended = {StreamResult::State::Pending};
};
