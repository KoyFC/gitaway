#pragma once

#include "connection.hpp"
#include "lan_secrets.hpp"
#include "udp_search.hpp"

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

// Asks in the local network which of the computers are there, without blocking. Anyone
// can read the question, but only who has the key of a computer can answer for it: see
// discovery.ts in the server. The address of an answer is not proved until the TLS
// handshake.
class Discovery : public UdpSearch
{
public:
	static constexpr uint16_t PORT = 8421;
	// As many as fit in a question
	static constexpr size_t MAX_KEYS = 8;
	// For each computer. More than one, so that a copied answer can't hide the true one.
	static constexpr size_t MAX_ENDPOINTS = 3;

	// Sends the question to the destinations. false if the console could not. psa_crypto_init()
	// has to be called first. now is in milliseconds, from any clock that never goes back.
	bool start(const std::vector<std::string>& keys, const std::vector<Endpoint>& destinations, uint64_t now);
	void reset();

	// Where the computer of each key answered from, in the order of the keys
	const std::vector<std::vector<Endpoint>>& getFound() const { return found; }

private:
	std::string buildQuery(const lan::Nonce& nonce) const override;
	void readAnswer(std::string_view answer, uint32_t address) override;

	std::vector<lan::Secret> keyHashes;
	std::vector<std::vector<Endpoint>> found;
};

// keyHashes can't have more than MAX_KEYS
std::string buildDiscoveryQuery(const std::vector<lan::Secret>& keyHashes, const lan::Nonce& nonce);
// The port in an answer to the question with that nonce, from the computer of that key,
// or 0 if it is not one
uint16_t parseDiscoveryAnswer(std::string_view answer, const lan::Secret& keyHash, const lan::Nonce& nonce);
