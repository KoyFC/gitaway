#include "udp_search.hpp"

#include "config.hpp"

#include <arpa/inet.h>
#include <fcntl.h>
#include <iterator>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

// The rest wait for the next call, so that a flood can't keep it here
constexpr int MAX_DATAGRAMS_PER_UPDATE = 16;

} // namespace

bool UdpSearch::beginSearch(const std::vector<Endpoint>& newDestinations, uint64_t now)
{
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

bool UdpSearch::update(uint64_t now)
{
	if (socketFd < 0)
		return false;

	for (int i = 0; i < MAX_DATAGRAMS_PER_UPDATE; i++)
	{
		char answer[BUFFER_BYTES];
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
		closeSocket();
		return false;
	}
	if (nonces.size() < std::size(SEND_TIMES_MS) && elapsed >= SEND_TIMES_MS[nonces.size()])
		send();
	return true;
}

void UdpSearch::handleAnswer(std::string_view answer, uint32_t address)
{
	bool isAllowed = isPrivateAddress(address);
#ifndef __3DS__
	// The tests on the PC only use loopback
	isAllowed = isAllowed || address >> 24 == 127;
#endif
	if (isAllowed)
		readAnswer(answer, address);
}

void UdpSearch::endSearch()
{
	closeSocket();
	destinations.clear();
	nonces.clear();
	isSent = false;
}

// A new nonce each time, as the server does not answer one twice. A destination that
// can't be sent to now can be later, so that does not make it fail.
bool UdpSearch::send()
{
	lan::Nonce nonce;
	if (!lan::getRandom(nonce.data(), nonce.size()))
		return false;
	const std::string query = buildQuery(nonce);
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

void UdpSearch::closeSocket()
{
	if (socketFd >= 0)
		close(socketFd);
	socketFd = -1;
}
