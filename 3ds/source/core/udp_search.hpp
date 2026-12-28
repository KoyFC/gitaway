#pragma once

#include "connection.hpp"
#include "lan_secrets.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

// A question to the local network, sent more than once, and its answers, without
// blocking. Each kind of search only says what it asks and how it reads an answer.
class UdpSearch
{
public:
	// UDP can lose a question, so it is sent more than once
	static constexpr uint64_t SEND_TIMES_MS[] = {0, 300, 1'000};
	static constexpr uint64_t DURATION_MS = 2'500;

	UdpSearch(const UdpSearch&) = delete;
	UdpSearch& operator=(const UdpSearch&) = delete;

	// false once it has ended
	bool update(uint64_t now);
	// If none of the questions could be sent so far
	bool hasSendFailed() const { return !isSent; }

	// What update() does with each datagram
	void handleAnswer(std::string_view answer, uint32_t address);

protected:
	// Longer than any answer, to tell the longer ones apart
	static constexpr size_t BUFFER_BYTES = 256;

	UdpSearch() = default;
	~UdpSearch() { closeSocket(); }

	// Sends the first question. false if the console could not. now is in milliseconds, from
	// any clock that never goes back.
	bool beginSearch(const std::vector<Endpoint>& newDestinations, uint64_t now);
	void endSearch();
	// Of the questions that have been sent
	const std::vector<lan::Nonce>& getNonces() const { return nonces; }

private:
	// Empty if the question could not be built
	virtual std::string buildQuery(const lan::Nonce& nonce) const = 0;
	// Of an address that is allowed to answer
	virtual void readAnswer(std::string_view answer, uint32_t address) = 0;

	bool send();
	void closeSocket();

	std::vector<Endpoint> destinations;
	std::vector<lan::Nonce> nonces;
	uint64_t startTime = 0;
	int socketFd = -1;
	bool isSent = false;
};
