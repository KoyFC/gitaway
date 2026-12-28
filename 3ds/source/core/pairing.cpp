#include "pairing.hpp"

#include "config.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

constexpr std::string_view QUERY_HEADER = "GTWY\x01\x03";
constexpr size_t QUERY_BYTES = 128;
constexpr std::string_view ANSWER_HEADER = "GTWY\x01\x04";
// Header, port, nonce and the length of the name
constexpr size_t ANSWER_NAME_AT = 6 + 2 + lan::NONCE_BYTES + 1;
constexpr size_t MAX_ANSWER_BYTES = ANSWER_NAME_AT + pairing::NAME_MAX_BYTES;
// The rest wait for the next call, so that a flood can't keep it here
constexpr int MAX_DATAGRAMS_PER_UPDATE = 16;

constexpr std::string_view M1_HEADER = "GTWY\x01\x05";
constexpr size_t M2_BYTES = pairing::PUBLIC_KEY_BYTES + lan::NONCE_BYTES;

} // namespace

bool PairingSearch::start(const std::vector<Endpoint>& newDestinations, uint64_t now)
{
	reset();
	destinations = newDestinations;
	startTime = now;

	socketFd = socket(AF_INET, SOCK_DGRAM, 0);
	if (socketFd < 0 || fcntl(socketFd, F_SETFL, O_NONBLOCK) < 0)
		return false;
	// The console does not ask for it, so it does not matter if it can't be set
	const int isAllowed = 1;
	setsockopt(socketFd, SOL_SOCKET, SO_BROADCAST, &isAllowed, sizeof(isAllowed));
	return send();
}

bool PairingSearch::update(uint64_t now)
{
	if (socketFd < 0)
		return false;

	for (int i = 0; i < MAX_DATAGRAMS_PER_UPDATE; i++)
	{
		// One more than the longest answer, to tell the longer ones apart
		char answer[MAX_ANSWER_BYTES + 1];
		sockaddr_in sender = {};
		socklen_t senderSize = sizeof(sender);
		const ssize_t size =
			recvfrom(socketFd, answer, sizeof(answer), 0, reinterpret_cast<sockaddr*>(&sender), &senderSize);
		if (size < 0)
			break;
		handleAnswer({answer, static_cast<size_t>(size)}, ntohl(sender.sin_addr.s_addr));
	}

	const uint64_t elapsed = now - startTime;
	if (elapsed >= DURATION_MS)
	{
		// What arrives later is ignored
		close(socketFd);
		socketFd = -1;
		return false;
	}
	if (nonces.size() < std::size(SEND_TIMES_MS) && elapsed >= SEND_TIMES_MS[nonces.size()])
		send();
	return true;
}

void PairingSearch::reset()
{
	if (socketFd >= 0)
		close(socketFd);
	socketFd = -1;
	destinations.clear();
	nonces.clear();
	found.clear();
	isSent = false;
}

void PairingSearch::handleAnswer(std::string_view answer, uint32_t address)
{
	bool isAllowed = isPrivateAddress(address);
#ifndef __3DS__
	// The tests on the PC only use loopback
	isAllowed = isAllowed || address >> 24 == 127;
#endif
	if (!isAllowed || answer.size() < ANSWER_NAME_AT || !answer.starts_with(ANSWER_HEADER)
		|| answer.size() != ANSWER_NAME_AT + static_cast<uint8_t>(answer[ANSWER_NAME_AT - 1]))
		return;
	const uint16_t port = static_cast<uint16_t>(static_cast<uint8_t>(answer[6]) << 8 | static_cast<uint8_t>(answer[7]));
	const std::string_view name = answer.substr(ANSWER_NAME_AT);
	const bool isAsked = std::any_of(nonces.begin(), nonces.end(), [answer](const lan::Nonce& nonce) {
		return std::equal(nonce.begin(), nonce.end(), reinterpret_cast<const uint8_t*>(answer.data()) + 8);
	});
	if (port == 0 || !isAsked || name.size() > pairing::NAME_MAX_BYTES || !isValidName(name))
		return;

	const Endpoint endpoint = {address, port};
	const bool isKnown = std::any_of(found.begin(), found.end(),
		[&endpoint](const PairingPc& pc) { return pc.endpoint == endpoint; });
	if (!isKnown && found.size() < MAX_PCS)
		found.push_back({endpoint, std::string(name)});
}

// A new nonce each time, as the server does not answer one twice. A destination that
// can't be sent to now can be later, so that does not make it fail.
bool PairingSearch::send()
{
	lan::Nonce nonce;
	if (!lan::getRandom(nonce.data(), nonce.size()))
		return false;
	std::string query(QUERY_HEADER);
	query.append(nonce.begin(), nonce.end());
	query.resize(QUERY_BYTES);
	nonces.push_back(nonce);

	for (const Endpoint& destination : destinations)
	{
		sockaddr_in to = {};
		to.sin_family = AF_INET;
		to.sin_port = htons(destination.port);
		to.sin_addr.s_addr = htonl(destination.address);
		isSent = sendto(socketFd, query.data(), query.size(), 0, reinterpret_cast<sockaddr*>(&to), sizeof(to))
			== static_cast<ssize_t>(query.size()) || isSent;
	}
	return true;
}

void PairingSession::start(const Endpoint& pc, uint64_t now)
{
	reset();
	state = State::Connecting;
	stepStart = now;

	pairing::Hash commitment;
	if (!keys.generate() || !lan::getRandom(exchange.deviceNonce.data(), exchange.deviceNonce.size()))
		return fail(Error::Internal);
	exchange.devicePublic = keys.getPublicKey();
	if (!pairing::getCommitment(exchange.devicePublic, exchange.deviceNonce, commitment))
		return fail(Error::Internal);
	output = M1_HEADER;
	output.append(commitment.begin(), commitment.end());

	socket = std::make_unique<SocketStream>();
	if (!socket->start(pc.address, pc.port))
		fail(Error::Refused);
}

PairingSession::State PairingSession::update(uint64_t now)
{
	switch (state)
	{
	case State::Connecting:
		if (!isConnected)
		{
			const StreamResult result = socket->isConnected();
			isConnected = result.state == StreamResult::State::Done;
			if (!isConnected && result.state != StreamResult::State::Pending)
				fail(Error::Refused);
		}
		// Only once something is sent is it known that it connected
		if (state == State::Connecting && isConnected && write() && sent > 0)
		{
			state = State::Exchanging;
			stepStart = now;
		}
		else if (state == State::Connecting && now - stepStart >= CONNECT_TIMEOUT_MS)
			fail(Error::Timeout);
		break;

	case State::Exchanging:
		if (!write())
			break;
		if (sent == output.size())
		{
			if (hasPcKey)
				state = State::ShowingPin;
			else if (read(M2_BYTES, true))
				handlePcKey();
		}
		if (state == State::ShowingPin)
			stepStart = now;
		else if (state == State::Exchanging && now - stepStart >= EXCHANGE_TIMEOUT_MS)
			fail(Error::Timeout);
		break;

	case State::ShowingPin:
		// The length of the name says how long the rest is
		if (input.empty())
		{
			if (read(1, false))
			{
				const size_t length = static_cast<uint8_t>(input[0]);
				if (length == 0 || length > pairing::NAME_MAX_BYTES)
					fail(Error::Invalid);
			}
		}
		else if (read(1 + static_cast<uint8_t>(input[0]) + pairing::HASH_BYTES, true))
			handleAccept();
		if (state == State::ShowingPin && now - stepStart >= PIN_TIMEOUT_MS)
			fail(Error::Timeout);
		break;

	case State::Accepted:
		isSilent();
		break;

	case State::Finishing:
		if (!isFinishTimed)
		{
			stepStart = now;
			isFinishTimed = true;
		}
		// A PC that has already left would not get it, though it could still be written
		if (sent == 0 && !isSilent())
			break;
		if (!write())
			break;
		if (sent == output.size())
		{
			state = State::Done;
			stepStart = now;
		}
		else if (now - stepStart >= FINISH_TIMEOUT_MS)
			fail(Error::Timeout);
		break;

	case State::Done:
		if (socket != nullptr)
		{
			char data[16];
			// The PC closes once it has it, which is not an error
			if (socket->read(data, sizeof(data)).state != StreamResult::State::Pending || now - stepStart >= LINGER_MS)
				socket.reset();
		}
		break;

	case State::Failed:
		break;
	}
	return state;
}

bool PairingSession::finish()
{
	if (state != State::Accepted)
		return false;
	output.assign(secrets.deviceMac.bytes.begin(), secrets.deviceMac.bytes.end());
	sent = 0;
	isFinishTimed = false;
	state = State::Finishing;
	return true;
}

void PairingSession::reset()
{
	socket.reset();
	keys.reset();
	secrets.wipe();
	exchange = {};
	name.clear();
	output.clear();
	input.clear();
	sent = 0;
	state = State::Failed;
	error = Error::None;
	isConnected = false;
	hasPcKey = false;
	isFinishTimed = false;
}

const std::string& PairingSession::getKey() const
{
	static const std::string NONE;
	// The name is only set once the PC has shown that it has the same secrets
	return name.empty() ? NONE : secrets.key;
}

void PairingSession::fail(Error reason)
{
	reset();
	error = reason;
}

bool PairingSession::write()
{
	if (sent == output.size())
		return true;
	const StreamResult result = socket->write(output.data() + sent, output.size() - sent);
	if (result.state == StreamResult::State::Done)
		sent += result.bytes;
	else if (result.state != StreamResult::State::Pending)
	{
		// The first write is what tells that it could not connect
		fail(state == State::Connecting ? Error::Refused : Error::Closed);
		return false;
	}
	return true;
}

bool PairingSession::read(size_t size, bool isLast)
{
	// The longest message is M4
	char data[1 + pairing::NAME_MAX_BYTES + pairing::HASH_BYTES + 1];
	const size_t wanted = std::min(size - input.size() + (isLast ? 1 : 0), sizeof(data));
	const StreamResult result = socket->read(data, wanted);
	if (result.state == StreamResult::State::Pending)
		return false;
	if (result.state != StreamResult::State::Done)
	{
		fail(Error::Closed);
		return false;
	}
	input.append(data, result.bytes);
	if (input.size() > size)
	{
		fail(Error::Invalid);
		return false;
	}
	return input.size() == size;
}

bool PairingSession::isSilent()
{
	char data[1];
	const StreamResult result = socket->read(data, sizeof(data));
	if (result.state == StreamResult::State::Pending)
		return true;
	fail(result.state == StreamResult::State::Done ? Error::Invalid : Error::Closed);
	return false;
}

// With the key of the PC, sends ours and derives everything
void PairingSession::handlePcKey()
{
	std::copy_n(input.begin(), exchange.pcPublic.size(), exchange.pcPublic.begin());
	std::copy_n(input.begin() + exchange.pcPublic.size(), exchange.pcNonce.size(), exchange.pcNonce.begin());
	input.clear();

	lan::Secret shared;
	if (!keys.agree(exchange.pcPublic, shared))
		return fail(Error::Invalid);
	// Not needed any more
	keys.reset();
	if (!pairing::deriveSecrets(shared, exchange, secrets))
		return fail(Error::Internal);

	hasPcKey = true;
	output.assign(exchange.devicePublic.begin(), exchange.devicePublic.end());
	output.append(exchange.deviceNonce.begin(), exchange.deviceNonce.end());
	sent = 0;
	if (write() && sent == output.size())
		state = State::ShowingPin;
}

void PairingSession::handleAccept()
{
	const std::string_view received(input.data() + 1, input.size() - 1 - pairing::HASH_BYTES);
	pairing::Hash expected;
	if (!pairing::getPcMac(secrets.root, received, expected))
		return fail(Error::Internal);
	if (!pairing::isSameHash(expected.data(), reinterpret_cast<const uint8_t*>(input.data() + input.size())
			- pairing::HASH_BYTES)
		|| !isValidName(received))
		return fail(Error::Invalid);
	name = received;
	input.clear();
	state = State::Accepted;
}
