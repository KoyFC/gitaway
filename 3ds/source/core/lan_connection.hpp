#pragma once

#include "connection.hpp"
#include "socket_stream.hpp"
#include "tls_stream.hpp"

#include <memory>
#include <string>
#include <vector>

// Connects to a computer in the local network, with TLS. It tries each address until one
// passes the handshake: what answers the search can be anyone, and only the computer has
// the PSK. Nothing of a request exists until then.
class LanConnection
{
public:
	LanConnection() = default;
	LanConnection(const LanConnection&) = delete;
	LanConnection& operator=(const LanConnection&) = delete;
	// The TLS one uses the socket one, so it goes first
	~LanConnection() { tls.reset(); }

	enum class Status
	{
		Pending,
		Connected,
		Failed,
	};

	enum class Error
	{
		None,
		// Nothing answered in time
		Timeout,
		// Nothing listens there
		Refused,
		// It closed the connection during the handshake
		Closed,
		// It does not have the PSK of the key, or speaks something else
		Rejected,
		// The console could not do it
		Internal,
	};

	// For each address. A silent one must not keep the next one waiting for long.
	static constexpr uint64_t CONNECT_TIMEOUT_MS = 3'000;
	static constexpr uint64_t HANDSHAKE_TIMEOUT_MS = 8'000;

	// psa_crypto_init() has to be called first. now is in milliseconds, from any clock
	// that never goes back.
	void start(const std::vector<Endpoint>& addresses, const std::string& key, uint64_t now);
	// Does what it can without waiting
	Status update(uint64_t now);
	// Only after Connected
	Stream* getStream() { return tls.get(); }
	// The one that passed. Only after Connected.
	const Endpoint& getEndpoint() const { return endpoints[index]; }

	// After Failed. Of all the addresses, the one that got furthest.
	Error getError() const { return error; }
	// The step and its code, as in "tls -30592"
	const std::string& getErrorDetail() const { return errorDetail; }

private:
	enum class Step
	{
		Next,
		Connecting,
		Handshake,
		Done,
	};

	void fail(Error reason, std::string detail);

	lan::Secret keyHash;
	std::vector<Endpoint> endpoints;
	size_t index = 0;
	Step step = Step::Done;
	uint64_t stepStart = 0;
	std::unique_ptr<SocketStream> socket;
	std::unique_ptr<TlsStream> tls;
	Status status = Status::Failed;
	Error error = Error::None;
	std::string errorDetail;
};
