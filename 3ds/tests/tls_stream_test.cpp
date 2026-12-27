#include "check.hpp"
#include "http_request.hpp"
#include "tls_server.hpp"
#include "tls_stream.hpp"

#include <psa/crypto.h>

#include <cstring>

namespace {

const std::string KEY = "gitaway-test-key-of-the-lan-vectors-0000000";
const Computer COMPUTER = {"PC", 0xC0A80102, 8421, KEY};

// The connection to a server in memory. It takes and gives the bytes in small parts, says
// Pending every other time, and can be closed after some bytes of each direction.
struct Pipe : Stream
{
	explicit Pipe(TlsServer& server) : server(server) {}

	StreamResult write(const char* data, size_t size) override
	{
		if (isHeld())
			return {StreamResult::State::Pending};
		if (sent >= closeAfterSent)
			return {StreamResult::State::Closed};
		size = std::min({size, partSize, closeAfterSent - sent});
		server.input.append(data, size);
		sent += size;
		server.update();
		return {StreamResult::State::Done, size};
	}

	StreamResult read(char* data, size_t size) override
	{
		if (isHeld())
			return {StreamResult::State::Pending};
		if (received >= closeAfterReceived)
			return {StreamResult::State::Closed};
		server.update();
		if (server.output.empty())
			return {server.hasFailed ? StreamResult::State::Closed : StreamResult::State::Pending};
		size = std::min({size, partSize, server.output.size(), closeAfterReceived - received});
		server.output.copy(data, size);
		server.output.erase(0, size);
		received += size;
		return {StreamResult::State::Done, size};
	}

	bool isHeld()
	{
		isPending = !isPending;
		return isPending;
	}

	TlsServer& server;
	size_t partSize = 100;
	size_t sent = 0;
	size_t received = 0;
	size_t closeAfterSent = SIZE_MAX;
	size_t closeAfterReceived = SIZE_MAX;
	bool isPending = false;
};

lan::Secret hashOf(const std::string& key)
{
	lan::Secret hash;
	CHECK(lan::hashKey(key, hash));
	return hash;
}

StreamResult shake(TlsStream& tls)
{
	StreamResult result = tls.handshake();
	for (int i = 0; i < 100'000 && result.state == StreamResult::State::Pending; i++)
		result = tls.handshake();
	return result;
}

template <size_t Size>
std::string toHex(const std::array<uint8_t, Size>& bytes)
{
	std::string text;
	for (const uint8_t byte : bytes)
	{
		char pair[3];
		snprintf(pair, sizeof(pair), "%02x", byte);
		text += pair;
	}
	return text;
}

// The same vectors as in the tests of the server
void testVectors()
{
	const lan::Secret hash = hashOf(KEY);
	CHECK(toHex(hash.bytes) == "1c3748be8ba512c8c950e38f2a8237fff85f1b15caf2590a3fd2019711ecb9a7");
	lan::Secret psk;
	CHECK(lan::derivePsk(hash, psk));
	CHECK(toHex(psk.bytes) == "d6a7ce2e5dccb0a86146f64662a7281b3d1bb846ef76360cc39bce303c12d8f3");

	lan::Nonce nonce;
	for (size_t i = 0; i < nonce.size(); i++)
		nonce[i] = static_cast<uint8_t>(i);
	lan::Identity identity;
	CHECK(lan::getPskIdentity(hash, nonce, identity));
	CHECK(std::string(identity.begin(), identity.end())
		== "000102030405060708090a0b0c0d0e0fc687550d2872fc92abce4890d6759e95");
	lan::Tag tag;
	CHECK(lan::getFindTag(hash, nonce, tag));
	CHECK(toHex(tag) == "6823e0732c7c2cc93d8d79c9ed6e4fd0");
	lan::Tag here;
	CHECK(lan::getHereTag(hash, nonce, 8421, here));
	CHECK(toHex(here) == "246b23ea61e0d99941a1d2e8f3817e8e");
	CHECK(lan::isSameTag(here.data(), here.data()));
	CHECK(!lan::isSameTag(here.data(), tag.data()));
}

struct Exchange
{
	HttpError error = HttpError::None;
	int status = 0;
	bool hasSent = false;
	bool canRetry = false;
};

Exchange exchange(TlsStream& tls, TlsServer& server, const std::string& body)
{
	const std::string response = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
	HttpRequest http;
	http.start(tls, COMPUTER, "/api/commit", "", 0, body);
	bool hasAnswered = false;
	int updates = 0;
	while (!http.update(0) && ++updates < 100'000)
	{
		server.update();
		const size_t bodyStart = server.decrypted.find("\r\n\r\n");
		if (!hasAnswered && bodyStart != std::string::npos && server.decrypted.size() >= bodyStart + 4 + body.size())
		{
			hasAnswered = true;
			server.write(response);
		}
	}
	CHECK(updates < 100'000);
	return {http.getError(), http.getStatus(), http.hasSent(), http.canRetry()};
}

size_t countPosts(const std::string& text)
{
	size_t count = 0;
	for (size_t at = text.find("POST "); at != std::string::npos; at = text.find("POST ", at + 1))
		count++;
	return count;
}

void testHandshake()
{
	TlsServer server(KEY);
	Pipe pipe(server);
	TlsStream tls;
	CHECK(tls.start(pipe, hashOf(KEY)));
	// Nothing can be written before it
	CHECK(tls.write("x", 1).state == StreamResult::State::Failed);
	CHECK(shake(tls).state == StreamResult::State::Done);
	CHECK(server.isEstablished && server.decrypted.empty());
	CHECK(server.identity.size() == lan::IDENTITY_CHARS);
	CHECK(std::string(mbedtls_ssl_get_ciphersuite(&server.ssl)) == "TLS-ECDHE-PSK-WITH-CHACHA20-POLY1305-SHA256");

	// A new one in each connection
	TlsServer other(KEY);
	Pipe otherPipe(other);
	TlsStream second;
	CHECK(second.start(otherPipe, hashOf(KEY)));
	CHECK(shake(second).state == StreamResult::State::Done);
	CHECK(other.identity != server.identity);

	const Exchange result = exchange(tls, server, std::string(6000, 'a'));
	CHECK(result.error == HttpError::None && result.status == 200);
	CHECK(countPosts(server.decrypted) == 1);
}

void testWithoutTheKey()
{
	TlsServer server("another key");
	Pipe pipe(server);
	TlsStream tls;
	CHECK(tls.start(pipe, hashOf(KEY)));
	const StreamResult result = shake(tls);
	CHECK(result.state != StreamResult::State::Done && result.state != StreamResult::State::Pending);
	CHECK(!server.isEstablished && server.decrypted.empty());
	// It is not used again
	CHECK(tls.write("x", 1).state == result.state);
	CHECK(tls.read(nullptr, 0).state == result.state);
}

void testClosedInHandshake()
{
	for (const size_t after : {size_t(0), size_t(1), size_t(60), size_t(200)})
	{
		TlsServer server(KEY);
		Pipe pipe(server);
		pipe.closeAfterSent = after;
		TlsStream tls;
		CHECK(tls.start(pipe, hashOf(KEY)));
		CHECK(shake(tls).state == StreamResult::State::Closed);
		CHECK(server.decrypted.empty());
	}
}

// The connection is closed at every point of a POST and of its response: the server gets
// it at most once, and it counts as sent from the first byte given to TLS
void testPostCutAnywhere()
{
	const std::string body(3000, 'b');
	size_t handshakeSent = 0;
	size_t handshakeReceived = 0;
	size_t totalSent = 0;
	size_t totalReceived = 0;
	{
		TlsServer server(KEY);
		Pipe pipe(server);
		TlsStream tls;
		CHECK(tls.start(pipe, hashOf(KEY)));
		CHECK(shake(tls).state == StreamResult::State::Done);
		handshakeSent = pipe.sent;
		handshakeReceived = pipe.received;
		CHECK(exchange(tls, server, body).status == 200);
		totalSent = pipe.sent;
		totalReceived = pipe.received;
	}

	int complete = 0;
	const auto cut = [&](size_t afterSent, size_t afterReceived) {
		TlsServer server(KEY);
		Pipe pipe(server);
		TlsStream tls;
		CHECK(tls.start(pipe, hashOf(KEY)));
		CHECK(shake(tls).state == StreamResult::State::Done);
		pipe.closeAfterSent = afterSent;
		pipe.closeAfterReceived = afterReceived;
		const Exchange result = exchange(tls, server, body);
		CHECK(countPosts(server.decrypted) <= 1);
		CHECK(result.hasSent);
		CHECK(!result.canRetry);
		// Without the whole response, it is never taken as answered
		if (afterReceived < totalReceived || afterSent < totalSent)
			CHECK(result.error == HttpError::ConnectionLost && result.status == 0);
		if (server.decrypted.ends_with(body))
			complete++;
	};
	for (size_t at = handshakeSent; at < totalSent; at += 97)
		cut(at, SIZE_MAX);
	cut(totalSent - 1, SIZE_MAX);
	for (size_t at = handshakeReceived; at < totalReceived; at += 13)
		cut(SIZE_MAX, at);
	cut(SIZE_MAX, totalReceived - 1);
	// The cuts after the request let it arrive whole
	CHECK(complete > 0);
}

} // namespace

void testTlsStream()
{
	CHECK(psa_crypto_init() == PSA_SUCCESS);
	testVectors();
	testHandshake();
	testWithoutTheKey();
	testClosedInHandshake();
	testPostCutAnywhere();
}
