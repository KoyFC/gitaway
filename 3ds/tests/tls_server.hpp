#pragma once

#include "lan_secrets.hpp"

#include <mbedtls/ssl.h>

#include <algorithm>
#include <string>

// The other end of a TLS connection, as the server of gitaway: it takes the identity of
// whoever has the key, and answers with its PSK. Bytes go through two strings.
struct TlsServer
{
	explicit TlsServer(const std::string& deviceKey)
	{
		lan::hashKey(deviceKey, keyHash);
		mbedtls_ssl_config_init(&config);
		mbedtls_ssl_init(&ssl);
		mbedtls_ssl_config_defaults(&config, MBEDTLS_SSL_IS_SERVER, MBEDTLS_SSL_TRANSPORT_STREAM,
			MBEDTLS_SSL_PRESET_DEFAULT);
		mbedtls_ssl_conf_psk_cb(&config, givePsk, this);
		mbedtls_ssl_setup(&ssl, &config);
		mbedtls_ssl_set_bio(&ssl, this, sendBytes, receiveBytes, nullptr);
	}
	TlsServer(const TlsServer&) = delete;
	~TlsServer()
	{
		mbedtls_ssl_free(&ssl);
		mbedtls_ssl_config_free(&config);
	}

	// Takes what has arrived, and keeps what it decrypts
	void update()
	{
		if (hasFailed)
			return;
		if (!isEstablished)
		{
			const int result = mbedtls_ssl_handshake(&ssl);
			isEstablished = result == 0;
			hasFailed = result != 0 && result != MBEDTLS_ERR_SSL_WANT_READ && result != MBEDTLS_ERR_SSL_WANT_WRITE;
			return;
		}
		unsigned char data[1024];
		int result;
		while ((result = mbedtls_ssl_read(&ssl, data, sizeof(data))) > 0)
			decrypted.append(reinterpret_cast<char*>(data), static_cast<size_t>(result));
	}

	void write(const std::string& text)
	{
		size_t sent = 0;
		while (sent < text.size())
		{
			const int result = mbedtls_ssl_write(&ssl, reinterpret_cast<const unsigned char*>(text.data()) + sent,
				text.size() - sent);
			if (result <= 0)
				return;
			sent += static_cast<size_t>(result);
		}
	}

	static int givePsk(void* context, mbedtls_ssl_context* ssl, const unsigned char* identity, size_t size)
	{
		TlsServer& self = *static_cast<TlsServer*>(context);
		self.identity.assign(reinterpret_cast<const char*>(identity), size);
		lan::Secret psk;
		lan::derivePsk(self.keyHash, psk);
		return mbedtls_ssl_set_hs_psk(ssl, psk.bytes.data(), psk.bytes.size());
	}

	static int sendBytes(void* context, const unsigned char* data, size_t size)
	{
		static_cast<TlsServer*>(context)->output.append(reinterpret_cast<const char*>(data), size);
		return static_cast<int>(size);
	}

	static int receiveBytes(void* context, unsigned char* data, size_t size)
	{
		TlsServer& self = *static_cast<TlsServer*>(context);
		if (self.input.empty())
			return MBEDTLS_ERR_SSL_WANT_READ;
		size = std::min(size, self.input.size());
		self.input.copy(reinterpret_cast<char*>(data), size);
		self.input.erase(0, size);
		return static_cast<int>(size);
	}

	lan::Secret keyHash;
	mbedtls_ssl_config config;
	mbedtls_ssl_context ssl;
	std::string input;
	std::string output;
	std::string decrypted;
	std::string identity;
	bool isEstablished = false;
	bool hasFailed = false;
};
