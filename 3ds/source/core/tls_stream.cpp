#include "tls_stream.hpp"

#include <mbedtls/platform_util.h>

namespace {

// The only one. The list has to outlive the configuration.
constexpr int CIPHERSUITES[] = {MBEDTLS_TLS_ECDHE_PSK_WITH_CHACHA20_POLY1305_SHA256, 0};

bool isWaiting(int result)
{
	return result == MBEDTLS_ERR_SSL_WANT_READ || result == MBEDTLS_ERR_SSL_WANT_WRITE;
}

} // namespace

TlsStream::TlsStream()
{
	mbedtls_ssl_config_init(&config);
	mbedtls_ssl_init(&ssl);
}

TlsStream::~TlsStream()
{
	// Both clear their secrets
	mbedtls_ssl_free(&ssl);
	mbedtls_ssl_config_free(&config);
}

bool TlsStream::start(Stream& newTransport, const lan::Secret& keyHash)
{
	transport = &newTransport;
	lan::Secret psk;
	lan::Nonce nonce;
	lan::Identity identity;
	if (!lan::derivePsk(keyHash, psk) || !lan::getRandom(nonce.data(), nonce.size())
		|| !lan::getPskIdentity(keyHash, nonce, identity))
		return false;

	const bool isReady = mbedtls_ssl_config_defaults(&config, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM,
			MBEDTLS_SSL_PRESET_DEFAULT) == 0
		&& mbedtls_ssl_conf_psk(&config, psk.bytes.data(), psk.bytes.size(), identity.data(), identity.size()) == 0;
	mbedtls_platform_zeroize(identity.data(), identity.size());
	if (!isReady)
		return false;
	mbedtls_ssl_conf_ciphersuites(&config, CIPHERSUITES);
	mbedtls_ssl_conf_min_tls_version(&config, MBEDTLS_SSL_VERSION_TLS1_2);
	mbedtls_ssl_conf_max_tls_version(&config, MBEDTLS_SSL_VERSION_TLS1_2);
	// Without certificates, there is no name to check
	if (mbedtls_ssl_setup(&ssl, &config) != 0 || mbedtls_ssl_set_hostname(&ssl, nullptr) != 0)
		return false;
	mbedtls_ssl_set_bio(&ssl, this, sendBytes, receiveBytes, nullptr);
	return true;
}

StreamResult TlsStream::handshake()
{
	if (ended.state != StreamResult::State::Pending)
		return ended;
	if (isEstablished)
		return {StreamResult::State::Done};
	const int result = mbedtls_ssl_handshake(&ssl);
	if (isWaiting(result))
		return {StreamResult::State::Pending};
	if (result != 0)
		return end(result);
	// Nothing else was offered, but the key is only sent after this
	if (mbedtls_ssl_get_version_number(&ssl) != MBEDTLS_SSL_VERSION_TLS1_2
		|| mbedtls_ssl_get_ciphersuite_id_from_ssl(&ssl) != CIPHERSUITES[0])
		return end(MBEDTLS_ERR_SSL_HANDSHAKE_FAILURE);
	isEstablished = true;
	return {StreamResult::State::Done};
}

StreamResult TlsStream::read(char* data, size_t size)
{
	if (ended.state != StreamResult::State::Pending)
		return ended;
	if (!isEstablished)
		return {StreamResult::State::Failed, 0, MBEDTLS_ERR_SSL_BAD_INPUT_DATA};
	const int result = mbedtls_ssl_read(&ssl, reinterpret_cast<unsigned char*>(data), size);
	if (result > 0)
		return {StreamResult::State::Done, static_cast<size_t>(result)};
	if (isWaiting(result))
		return {StreamResult::State::Pending};
	return end(result == 0 ? MBEDTLS_ERR_SSL_CONN_EOF : result);
}

StreamResult TlsStream::write(const char* data, size_t size)
{
	if (ended.state != StreamResult::State::Pending)
		return ended;
	if (!isEstablished)
		return {StreamResult::State::Failed, 0, MBEDTLS_ERR_SSL_BAD_INPUT_DATA};
	// After Pending, Mbed TLS needs the same call again, and keeps what it has encrypted
	const int result = mbedtls_ssl_write(&ssl, reinterpret_cast<const unsigned char*>(data), size);
	if (result > 0)
		return {StreamResult::State::Done, static_cast<size_t>(result)};
	if (result == 0 || isWaiting(result))
		return {StreamResult::State::Pending};
	return end(result);
}

StreamResult TlsStream::end(int result)
{
	if (result == MBEDTLS_ERR_SSL_CONN_EOF || result == MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY)
		ended = {StreamResult::State::Closed};
	else
		ended = {StreamResult::State::Failed, 0, transportCode != 0 ? transportCode : result};
	return ended;
}

int TlsStream::sendBytes(void* context, const unsigned char* data, size_t size)
{
	TlsStream& self = *static_cast<TlsStream*>(context);
	const StreamResult result = self.transport->write(reinterpret_cast<const char*>(data), size);
	switch (result.state)
	{
	case StreamResult::State::Done:
		return static_cast<int>(result.bytes);
	case StreamResult::State::Pending:
		return MBEDTLS_ERR_SSL_WANT_WRITE;
	case StreamResult::State::Closed:
		return MBEDTLS_ERR_SSL_CONN_EOF;
	case StreamResult::State::Failed:
		break;
	}
	self.transportCode = result.code;
	return MBEDTLS_ERR_SSL_INTERNAL_ERROR;
}

int TlsStream::receiveBytes(void* context, unsigned char* data, size_t size)
{
	TlsStream& self = *static_cast<TlsStream*>(context);
	const StreamResult result = self.transport->read(reinterpret_cast<char*>(data), size);
	switch (result.state)
	{
	case StreamResult::State::Done:
		return static_cast<int>(result.bytes);
	case StreamResult::State::Pending:
		return MBEDTLS_ERR_SSL_WANT_READ;
	case StreamResult::State::Closed:
		return 0;
	case StreamResult::State::Failed:
		break;
	}
	self.transportCode = result.code;
	return MBEDTLS_ERR_SSL_INTERNAL_ERROR;
}
