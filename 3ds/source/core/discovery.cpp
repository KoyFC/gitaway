#include "discovery.hpp"

#include "config.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

constexpr std::string_view MAGIC = "GTWY";
constexpr char VERSION = 1;
constexpr char QUERY = 1;
constexpr char ANSWER = 2;
// Magic, version, type and port
constexpr size_t ANSWER_HEADER_BYTES = 8;
constexpr size_t ANSWER_BYTES = ANSWER_HEADER_BYTES + lan::TAG_BYTES;
// The rest wait for the next call, so that a flood can't keep it here
constexpr int MAX_DATAGRAMS_PER_UPDATE = 16;

} // namespace

std::string buildDiscoveryQuery(const std::vector<lan::Secret>& keyHashes, const lan::Nonce& nonce)
{
	std::string query(MAGIC);
	query += VERSION;
	query += QUERY;
	query += static_cast<char>(keyHashes.size());
	query += '\0';
	query.append(nonce.begin(), nonce.end());
	for (const lan::Secret& keyHash : keyHashes)
	{
		lan::Tag tag;
		if (!lan::getFindTag(keyHash, nonce, tag))
			return "";
		query.append(tag.begin(), tag.end());
	}
	return query;
}

uint16_t parseDiscoveryAnswer(std::string_view answer, const lan::Secret& keyHash, const lan::Nonce& nonce)
{
	if (answer.size() != ANSWER_BYTES || !answer.starts_with(MAGIC) || answer[4] != VERSION || answer[5] != ANSWER)
		return 0;
	const uint16_t port = static_cast<uint16_t>(static_cast<uint8_t>(answer[6]) << 8 | static_cast<uint8_t>(answer[7]));
	lan::Tag tag;
	if (port == 0 || !lan::getHereTag(keyHash, nonce, port, tag)
		|| !lan::isSameTag(tag.data(), reinterpret_cast<const uint8_t*>(answer.data() + ANSWER_HEADER_BYTES)))
		return 0;
	return port;
}

bool Discovery::start(const std::vector<std::string>& keys, const std::vector<Endpoint>& newDestinations, uint64_t now)
{
	reset();
	if (keys.empty() || keys.size() > MAX_KEYS)
		return false;
	for (const std::string& key : keys)
	{
		lan::Secret keyHash;
		if (!lan::hashKey(key, keyHash))
			return false;
		keyHashes.push_back(keyHash);
	}
	found.resize(keys.size());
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

bool Discovery::update(uint64_t now)
{
	if (socketFd < 0)
		return false;

	for (int i = 0; i < MAX_DATAGRAMS_PER_UPDATE; i++)
	{
		// One more than an answer has, to tell the longer ones apart
		char answer[ANSWER_BYTES + 1];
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

void Discovery::reset()
{
	if (socketFd >= 0)
		close(socketFd);
	socketFd = -1;
	keyHashes.clear();
	destinations.clear();
	nonces.clear();
	found.clear();
	isSent = false;
}

void Discovery::handleAnswer(std::string_view answer, uint32_t address)
{
	bool isAllowed = isPrivateAddress(address);
#ifndef __3DS__
	// The tests on the PC only use loopback
	isAllowed = isAllowed || address >> 24 == 127;
#endif
	if (answer.size() != ANSWER_BYTES || !isAllowed)
		return;
	for (size_t i = 0; i < keyHashes.size(); i++)
	{
		for (const lan::Nonce& nonce : nonces)
		{
			const uint16_t port = parseDiscoveryAnswer(answer, keyHashes[i], nonce);
			if (port == 0)
				continue;
			std::vector<Endpoint>& endpoints = found[i];
			const Endpoint endpoint = {address, port};
			if (endpoints.size() < MAX_ENDPOINTS
				&& std::find(endpoints.begin(), endpoints.end(), endpoint) == endpoints.end())
				endpoints.push_back(endpoint);
			return;
		}
	}
}

// A new nonce each time, as the server does not answer one twice. A destination that
// can't be sent to now can be later, so that does not make it fail.
bool Discovery::send()
{
	lan::Nonce nonce;
	if (!lan::getRandom(nonce.data(), nonce.size()))
		return false;
	const std::string query = buildDiscoveryQuery(keyHashes, nonce);
	if (query.empty())
		return false;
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
