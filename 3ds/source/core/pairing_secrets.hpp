#pragma once

#include "lan_secrets.hpp"

#include <psa/crypto.h>

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

// What both sides of a pairing derive. The PIN is not the key: it shows that nobody is in
// the middle of the ECDH between them. See pairing.ts in the server, which has the same test
// vectors. psa_crypto_init() has to be called before any of these.
namespace pairing {

// Uncompressed, so it starts with 04
constexpr size_t PUBLIC_KEY_BYTES = 65;
// Of the commitment and of the MACs
constexpr size_t HASH_BYTES = 32;
constexpr size_t NAME_MAX_BYTES = 96;
constexpr size_t PIN_DIGITS = 6;

using PublicKey = std::array<uint8_t, PUBLIC_KEY_BYTES>;
using Hash = std::array<uint8_t, HASH_BYTES>;

// The key pair of one connection, never to be used in another one
class KeyPair
{
public:
	KeyPair() = default;
	KeyPair(const KeyPair&) = delete;
	KeyPair& operator=(const KeyPair&) = delete;
	~KeyPair() { reset(); }

	// All of these return false if the console could not do it
	bool generate();
	// A fixed private key is only for the tests
	bool importPrivate(const lan::Secret& privateKey);
	// Also false if what was received is not a point of the curve
	bool agree(const PublicKey& otherPublic, lan::Secret& shared) const;
	void reset();

	const PublicKey& getPublicKey() const { return publicKey; }

private:
	bool exportPublic();

	mbedtls_svc_key_id_t id = MBEDTLS_SVC_KEY_ID_INIT;
	PublicKey publicKey = {};
};

// What the two have sent to each other
struct Exchange
{
	PublicKey devicePublic = {};
	lan::Nonce deviceNonce = {};
	PublicKey pcPublic = {};
	lan::Nonce pcNonce = {};
};

struct Secrets
{
	Secrets() = default;
	Secrets(const Secrets&) = delete;
	Secrets& operator=(const Secrets&) = delete;
	~Secrets() { wipe(); }

	void wipe();

	lan::Secret root;
	lan::Secret deviceMac;
	std::string pin;
	// The device key, as config.txt takes it
	std::string key;
};

bool getCommitment(const PublicKey& devicePublic, const lan::Nonce& deviceNonce, Hash& out);
bool deriveSecrets(const lan::Secret& shared, const Exchange& exchange, Secrets& out);
// false too if the name is longer than NAME_MAX_BYTES
bool getPcMac(const lan::Secret& root, std::string_view name, Hash& out);

// Takes the same time wherever they differ. Both have HASH_BYTES.
bool isSameHash(const uint8_t* first, const uint8_t* second);

} // namespace pairing
