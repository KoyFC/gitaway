#include "discovery.hpp"

#include <algorithm>

namespace {

constexpr std::string_view MAGIC = "GTWY";
constexpr char VERSION = 1;
constexpr char QUERY = 1;
constexpr char ANSWER = 2;
// Magic, version, type and port
constexpr size_t ANSWER_HEADER_BYTES = 8;
constexpr size_t ANSWER_BYTES = ANSWER_HEADER_BYTES + lan::TAG_BYTES;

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

bool Discovery::start(const std::vector<std::string>& keys, const std::vector<Endpoint>& destinations, uint64_t now)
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
	return beginSearch(destinations, now);
}

void Discovery::reset()
{
	endSearch();
	keyHashes.clear();
	found.clear();
}

std::string Discovery::buildQuery(const lan::Nonce& nonce) const
{
	return buildDiscoveryQuery(keyHashes, nonce);
}

void Discovery::readAnswer(std::string_view answer, uint32_t address)
{
	static_assert(ANSWER_BYTES < BUFFER_BYTES);
	if (answer.size() != ANSWER_BYTES)
		return;
	for (size_t i = 0; i < keyHashes.size(); i++)
	{
		for (const lan::Nonce& nonce : getNonces())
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
