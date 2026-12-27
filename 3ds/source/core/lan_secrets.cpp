#include "lan_secrets.hpp"

#include <mbedtls/platform_util.h>
#include <psa/crypto.h>

#include <algorithm>
#include <cstring>

namespace lan {

namespace {

constexpr std::string_view LABEL = "gitaway lan v1 ";
// The longest one, plus a nonce and a port
constexpr size_t MAX_MESSAGE_BYTES = 64;

// HMAC-SHA256 of the label followed by the data
bool derive(const Secret& keyHash, std::string_view label, const uint8_t* data, size_t size, Secret& out)
{
	uint8_t message[MAX_MESSAGE_BYTES];
	memcpy(message, LABEL.data(), LABEL.size());
	memcpy(message + LABEL.size(), label.data(), label.size());
	if (size > 0)
		memcpy(message + LABEL.size() + label.size(), data, size);
	const size_t messageSize = LABEL.size() + label.size() + size;

	psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
	psa_set_key_type(&attributes, PSA_KEY_TYPE_HMAC);
	psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_SIGN_MESSAGE);
	psa_set_key_algorithm(&attributes, PSA_ALG_HMAC(PSA_ALG_SHA_256));
	mbedtls_svc_key_id_t id = MBEDTLS_SVC_KEY_ID_INIT;
	if (psa_import_key(&attributes, keyHash.bytes.data(), keyHash.bytes.size(), &id) != PSA_SUCCESS)
		return false;
	size_t length = 0;
	const bool isDone = psa_mac_compute(id, PSA_ALG_HMAC(PSA_ALG_SHA_256), message, messageSize, out.bytes.data(),
		out.bytes.size(), &length) == PSA_SUCCESS && length == out.bytes.size();
	psa_destroy_key(id);
	return isDone;
}

bool getTag(const Secret& keyHash, std::string_view label, const uint8_t* data, size_t size, Tag& out)
{
	Secret full;
	if (!derive(keyHash, label, data, size, full))
		return false;
	std::copy_n(full.bytes.begin(), out.size(), out.begin());
	return true;
}

} // namespace

Secret::~Secret()
{
	mbedtls_platform_zeroize(bytes.data(), bytes.size());
}

bool hashKey(std::string_view key, Secret& out)
{
	size_t length = 0;
	return psa_hash_compute(PSA_ALG_SHA_256, reinterpret_cast<const uint8_t*>(key.data()), key.size(),
		out.bytes.data(), out.bytes.size(), &length) == PSA_SUCCESS && length == out.bytes.size();
}

bool derivePsk(const Secret& keyHash, Secret& out)
{
	return derive(keyHash, "psk", nullptr, 0, out);
}

bool getPskIdentity(const Secret& keyHash, const Nonce& nonce, Identity& out)
{
	Tag tag;
	if (!getTag(keyHash, "identity", nonce.data(), nonce.size(), tag))
		return false;
	constexpr char DIGITS[] = "0123456789abcdef";
	size_t i = 0;
	const auto add = [&out, &i, &DIGITS](uint8_t byte) {
		out[i++] = static_cast<uint8_t>(DIGITS[byte >> 4]);
		out[i++] = static_cast<uint8_t>(DIGITS[byte & 0xF]);
	};
	for (const uint8_t byte : nonce)
		add(byte);
	for (const uint8_t byte : tag)
		add(byte);
	return true;
}

bool getFindTag(const Secret& keyHash, const Nonce& nonce, Tag& out)
{
	return getTag(keyHash, "find", nonce.data(), nonce.size(), out);
}

bool getHereTag(const Secret& keyHash, const Nonce& nonce, uint16_t port, Tag& out)
{
	uint8_t data[NONCE_BYTES + 2];
	std::copy(nonce.begin(), nonce.end(), data);
	data[NONCE_BYTES] = static_cast<uint8_t>(port >> 8);
	data[NONCE_BYTES + 1] = static_cast<uint8_t>(port);
	return getTag(keyHash, "here", data, sizeof(data), out);
}

bool getRandom(uint8_t* data, size_t size)
{
	return psa_generate_random(data, size) == PSA_SUCCESS;
}

bool isSameTag(const uint8_t* first, const uint8_t* second)
{
	uint8_t difference = 0;
	for (size_t i = 0; i < TAG_BYTES; i++)
		difference = static_cast<uint8_t>(difference | (first[i] ^ second[i]));
	return difference == 0;
}

} // namespace lan
