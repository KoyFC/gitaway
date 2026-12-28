#pragma once

#include "connection.hpp"
#include "pairing_secrets.hpp"
#include "socket_stream.hpp"

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

// The console side of pairing with a PIN. See pairing-server.ts in the server for the
// messages. psa_crypto_init() has to be called first, and all of it uses it, so it has to
// be called from one thread.

// A PC that is waiting to pair
struct PairingPc
{
	Endpoint endpoint;
	// Anyone can answer with any name, so it is only to be shown
	std::string name;
};

// Asks in the local network which computers are waiting to pair, without blocking
class PairingSearch
{
public:
	static constexpr uint16_t PORT = 8422;
	static constexpr size_t MAX_PCS = 4;
	// UDP can lose a question, so it is sent more than once
	static constexpr uint64_t SEND_TIMES_MS[] = {0, 300, 1'000};
	static constexpr uint64_t DURATION_MS = 2'500;

	PairingSearch() = default;
	PairingSearch(const PairingSearch&) = delete;
	PairingSearch& operator=(const PairingSearch&) = delete;
	~PairingSearch() { reset(); }

	// Sends the question to the destinations. false if the console could not. now is in
	// milliseconds, from any clock that never goes back.
	bool start(const std::vector<Endpoint>& destinations, uint64_t now);
	// false once it has ended
	bool update(uint64_t now);
	void reset();

	// In the order in which they answered
	const std::vector<PairingPc>& getFound() const { return found; }
	// If none of the questions could be sent so far
	bool hasSendFailed() const { return !isSent; }

	// What update() does with each datagram
	void handleAnswer(std::string_view answer, uint32_t address);

private:
	bool send();

	std::vector<Endpoint> destinations;
	// Of the questions that have been sent
	std::vector<lan::Nonce> nonces;
	std::vector<PairingPc> found;
	uint64_t startTime = 0;
	int socketFd = -1;
	bool isSent = false;
};

// Pairs with one computer, without blocking
class PairingSession
{
public:
	enum class State
	{
		Connecting,
		Exchanging,
		// The user has to type the PIN on the PC
		ShowingPin,
		// The PC has the right PIN: the key can be saved, and then finish() called
		Accepted,
		// Telling the PC that the key is saved
		Finishing,
		Done,
		// See getError(). Also before start().
		Failed,
	};

	enum class Error
	{
		None,
		// Nothing listens there
		Refused,
		Timeout,
		// It closed the connection
		Closed,
		// It sent something that is not of the protocol
		Invalid,
		// The console could not do it
		Internal,
	};

	static constexpr uint64_t CONNECT_TIMEOUT_MS = 3'000;
	static constexpr uint64_t EXCHANGE_TIMEOUT_MS = 10'000;
	static constexpr uint64_t PIN_TIMEOUT_MS = 180'000;
	static constexpr uint64_t FINISH_TIMEOUT_MS = 5'000;
	// The longest that the socket stays open after Done, for the PC to close it first
	static constexpr uint64_t LINGER_MS = 1'000;

	PairingSession() = default;
	PairingSession(const PairingSession&) = delete;
	PairingSession& operator=(const PairingSession&) = delete;

	void start(const Endpoint& pc, uint64_t now);
	// Does what it can without waiting
	State update(uint64_t now);
	// Only in Accepted, once the key is saved. The next update() sends it.
	bool finish();
	void reset();

	State getState() const { return state; }
	Error getError() const { return error; }
	// From ShowingPin on, 6 digits
	const std::string& getPin() const { return secrets.pin; }
	// Of the PC, and its key. Empty until Accepted.
	const std::string& getName() const { return name; }
	const std::string& getKey() const;
	// After Done, update() has to be called until this is false. Closing at once could lose
	// what was just sent.
	bool isOpen() const { return socket != nullptr; }

private:
	void fail(Error reason);
	// false if it failed
	bool write();
	// Reads towards size bytes. One more is asked for if there can't be any after them, to
	// find it. true once it has them.
	bool read(size_t size, bool isLast);
	// Nothing has to come now
	bool isSilent();
	void handlePcKey();
	void handleAccept();

	std::unique_ptr<SocketStream> socket;
	pairing::KeyPair keys;
	pairing::Exchange exchange;
	pairing::Secrets secrets;
	std::string name;
	// The message that is being sent, how much of it is out, and the one being received
	std::string output;
	size_t sent = 0;
	std::string input;
	State state = State::Failed;
	Error error = Error::None;
	uint64_t stepStart = 0;
	bool isConnected = false;
	bool hasPcKey = false;
	bool isFinishTimed = false;
};
