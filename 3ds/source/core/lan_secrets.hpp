#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <string_view>

// What the app and the server use on the local network, derived from the device key on
// both sides. See lan-secrets.ts in the server, which has the same test vectors.
// psa_crypto_init() has to be called before any of these.
namespace lan {

constexpr size_t NONCE_BYTES = 16;
constexpr size_t TAG_BYTES = 16;
constexpr size_t IDENTITY_CHARS = 64;

// 32 bytes that are cleared from memory when they are not needed any more
struct Secret
{
	Secret() = default;
	Secret(const Secret&) = default;
	Secret& operator=(const Secret&) = default;
	~Secret();

	std::array<uint8_t, 32> bytes = {};
};

using Nonce = std::array<uint8_t, NONCE_BYTES>;
using Tag = std::array<uint8_t, TAG_BYTES>;
using Identity = std::array<uint8_t, IDENTITY_CHARS>;

// All of these return false if the console could not do it

// The SHA-256 of the key, which is what the others are derived from
bool hashKey(std::string_view key, Secret& out);
bool derivePsk(const Secret& keyHash, Secret& out);
// The name given in the handshake, as text
bool getPskIdentity(const Secret& keyHash, const Nonce& nonce, Identity& out);
bool getFindTag(const Secret& keyHash, const Nonce& nonce, Tag& out);
bool getHereTag(const Secret& keyHash, const Nonce& nonce, uint16_t port, Tag& out);
// From the generator of the console
bool getRandom(uint8_t* data, size_t size);

// Takes the same time wherever they differ
bool isSameTag(const uint8_t* first, const uint8_t* second);

} // namespace lan
