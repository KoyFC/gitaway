#include "pairing_secrets.hpp"

#include <mbedtls/platform_util.h>

#include <algorithm>

namespace pairing {

namespace {

constexpr std::string_view LABEL = "gitaway pair v1 ";

std::string label(std::string_view name)
{
	std::string message(LABEL);
	message += name;
	return message;
}

template <typename Bytes>
void append(std::string& message, const Bytes& bytes)
{
	message.append(bytes.begin(), bytes.end());
}

template <typename Out>
bool hash(const std::string& message, Out& out)
{
	size_t length = 0;
	return psa_hash_compute(PSA_ALG_SHA_256, reinterpret_cast<const uint8_t*>(message.data()), message.size(),
		out.data(), out.size(), &length) == PSA_SUCCESS && length == out.size();
}

// HMAC-SHA256
bool mac(const lan::Secret& key, const std::string& message, uint8_t* out)
{
	psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
	psa_set_key_type(&attributes, PSA_KEY_TYPE_HMAC);
	psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_SIGN_MESSAGE);
	psa_set_key_algorithm(&attributes, PSA_ALG_HMAC(PSA_ALG_SHA_256));
	mbedtls_svc_key_id_t id = MBEDTLS_SVC_KEY_ID_INIT;
	if (psa_import_key(&attributes, key.bytes.data(), key.bytes.size(), &id) != PSA_SUCCESS)
		return false;
	size_t length = 0;
	const bool isDone = psa_mac_compute(id, PSA_ALG_HMAC(PSA_ALG_SHA_256),
		reinterpret_cast<const uint8_t*>(message.data()), message.size(), out, HASH_BYTES, &length) == PSA_SUCCESS
		&& length == HASH_BYTES;
	psa_destroy_key(id);
	return isDone;
}

psa_key_attributes_t getPairAttributes()
{
	psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
	psa_set_key_type(&attributes, PSA_KEY_TYPE_ECC_KEY_PAIR(PSA_ECC_FAMILY_SECP_R1));
	psa_set_key_bits(&attributes, 256);
	psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_DERIVE);
	psa_set_key_algorithm(&attributes, PSA_ALG_ECDH);
	return attributes;
}

} // namespace

bool KeyPair::generate()
{
	reset();
	const psa_key_attributes_t attributes = getPairAttributes();
	return psa_generate_key(&attributes, &id) == PSA_SUCCESS && exportPublic();
}

bool KeyPair::importPrivate(const lan::Secret& privateKey)
{
	reset();
	const psa_key_attributes_t attributes = getPairAttributes();
	return psa_import_key(&attributes, privateKey.bytes.data(), privateKey.bytes.size(), &id) == PSA_SUCCESS
		&& exportPublic();
}

bool KeyPair::exportPublic()
{
	size_t length = 0;
	return psa_export_public_key(id, publicKey.data(), publicKey.size(), &length) == PSA_SUCCESS
		&& length == publicKey.size();
}

bool KeyPair::agree(const PublicKey& otherPublic, lan::Secret& shared) const
{
	size_t length = 0;
	return otherPublic[0] == 0x04
		&& psa_raw_key_agreement(PSA_ALG_ECDH, id, otherPublic.data(), otherPublic.size(), shared.bytes.data(),
			shared.bytes.size(), &length) == PSA_SUCCESS
		&& length == shared.bytes.size();
}

void KeyPair::reset()
{
	// Nothing to destroy if it was never made
	if (!mbedtls_svc_key_id_is_null(id))
		psa_destroy_key(id);
	id = MBEDTLS_SVC_KEY_ID_INIT;
	publicKey = {};
}

void Secrets::wipe()
{
	mbedtls_platform_zeroize(root.bytes.data(), root.bytes.size());
	mbedtls_platform_zeroize(deviceMac.bytes.data(), deviceMac.bytes.size());
	mbedtls_platform_zeroize(pin.data(), pin.size());
	mbedtls_platform_zeroize(key.data(), key.size());
	pin.clear();
	key.clear();
}

bool getCommitment(const PublicKey& devicePublic, const lan::Nonce& deviceNonce, Hash& out)
{
	std::string message = label("commit");
	append(message, devicePublic);
	append(message, deviceNonce);
	return hash(message, out);
}

bool deriveSecrets(const lan::Secret& shared, const Exchange& exchange, Secrets& out)
{
	out.wipe();
	std::string transcript = label("transcript");
	append(transcript, exchange.devicePublic);
	append(transcript, exchange.deviceNonce);
	append(transcript, exchange.pcPublic);
	append(transcript, exchange.pcNonce);
	Hash transcriptHash;
	if (!hash(transcript, transcriptHash))
		return false;

	std::string rootMessage = label("root");
	append(rootMessage, transcriptHash);
	lan::Secret pinBytes;
	lan::Secret keyBytes;
	if (!mac(shared, rootMessage, out.root.bytes.data()) || !mac(out.root, label("pin"), pinBytes.bytes.data())
		|| !mac(out.root, label("key"), keyBytes.bytes.data())
		|| !mac(out.root, label("device"), out.deviceMac.bytes.data()))
		return false;

	uint64_t number = 0;
	for (size_t i = 0; i < sizeof(number); i++)
		number = number << 8 | pinBytes.bytes[i];
	// From the last digit, with the leading zeros
	number %= 1'000'000;
	out.pin.assign(PIN_DIGITS, '0');
	for (size_t i = PIN_DIGITS; i > 0; i--, number /= 10)
		out.pin[i - 1] = static_cast<char>('0' + number % 10);

	constexpr char DIGITS[] = "0123456789abcdef";
	// So that it doesn't leave copies of a part of it in memory
	out.key.reserve(keyBytes.bytes.size() * 2);
	for (const uint8_t byte : keyBytes.bytes)
	{
		out.key += DIGITS[byte >> 4];
		out.key += DIGITS[byte & 0xF];
	}
	return true;
}

bool getPcMac(const lan::Secret& root, std::string_view name, Hash& out)
{
	if (name.size() > NAME_MAX_BYTES)
		return false;
	std::string message = label("pc");
	message += static_cast<char>(name.size());
	message += name;
	return mac(root, message, out.data());
}

bool isSameHash(const uint8_t* first, const uint8_t* second)
{
	uint8_t difference = 0;
	for (size_t i = 0; i < HASH_BYTES; i++)
		difference = static_cast<uint8_t>(difference | (first[i] ^ second[i]));
	return difference == 0;
}

} // namespace pairing
