#pragma once

#include <cstdint>
#include <netinet/in.h>
#include <string>
#include <string_view>
#include <vector>

enum class DnsResult
{
	Pending,
	Found,
	// The server says that the name doesn't exist or has no IPv4 address
	NotFound,
	// The server can't answer now
	ServerFailed,
	// Not an answer to this question. Anyone can send one, so it is ignored.
	Invalid,
	// See errno
	NetworkFailed,
};

// Finds the IPv4 address of a name without blocking. getaddrinfo() can't be cancelled,
// so the app would not close until it ended. A false answer is not a danger, because
// the servers of Tailscale have to prove who they are later.
class DnsQuery
{
public:
	DnsQuery() = default;
	DnsQuery(const DnsQuery&) = delete;
	DnsQuery& operator=(const DnsQuery&) = delete;
	~DnsQuery() { reset(); }

	// servers can't be empty. id has to be random. now is in milliseconds.
	DnsResult start(const std::string& name, const std::vector<sockaddr_in>& servers, uint16_t id, uint64_t now);
	DnsResult update(uint64_t now);
	void reset();

	// With the first number in the highest byte
	uint32_t getAddress() const { return address; }

private:
	DnsResult send(uint64_t now);

	int socketFd = -1;
	std::vector<sockaddr_in> servers;
	size_t nextServer = 0;
	uint64_t lastSendTime = 0;
	std::string question;
	uint32_t address = 0;
};

std::string buildDnsQuestion(std::string_view name, uint16_t id);
DnsResult parseDnsAnswer(std::string_view answer, std::string_view question, uint32_t& address);
