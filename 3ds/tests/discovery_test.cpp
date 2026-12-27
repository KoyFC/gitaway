#include "check.hpp"
#include "discovery.hpp"

#include <psa/crypto.h>

#include <arpa/inet.h>
#include <chrono>
#include <netinet/in.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

const std::string KEY = "gitaway-test-key-of-the-lan-vectors-0000000";
const std::string OTHER_KEY = "another-key-of-the-tests";
constexpr uint32_t LOOPBACK = 0x7F000001;
constexpr uint32_t PRIVATE = 0xC0A80102;

lan::Secret hashOf(const std::string& key)
{
	lan::Secret hash;
	CHECK(lan::hashKey(key, hash));
	return hash;
}

std::string fromHex(const std::string& hex)
{
	std::string bytes;
	for (size_t i = 0; i + 1 < hex.size(); i += 2)
		bytes += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
	return bytes;
}

lan::Nonce vectorNonce()
{
	lan::Nonce nonce;
	for (size_t i = 0; i < nonce.size(); i++)
		nonce[i] = static_cast<uint8_t>(i);
	return nonce;
}

// What the server of the key answers to a question
std::string answerTo(const std::string& query, const std::string& key, uint16_t port)
{
	lan::Nonce nonce;
	query.copy(reinterpret_cast<char*>(nonce.data()), nonce.size(), 8);
	lan::Tag tag;
	CHECK(lan::getHereTag(hashOf(key), nonce, port, tag));
	std::string answer = "GTWY\x01\x02";
	answer += static_cast<char>(port >> 8);
	answer += static_cast<char>(port);
	answer.append(tag.begin(), tag.end());
	return answer;
}

void testPackets()
{
	const std::string query = fromHex(
		"4754575901010100000102030405060708090a0b0c0d0e0f6823e0732c7c2cc93d8d79c9ed6e4fd0");
	CHECK(buildDiscoveryQuery({hashOf(KEY)}, vectorNonce()) == query);
	CHECK(buildDiscoveryQuery(std::vector<lan::Secret>(8, hashOf(KEY)), vectorNonce()).size() == 152);

	const std::string answer = fromHex("47545759010220e5246b23ea61e0d99941a1d2e8f3817e8e");
	CHECK(answerTo(query, KEY, 8421) == answer);
	CHECK(parseDiscoveryAnswer(answer, hashOf(KEY), vectorNonce()) == 8421);
	CHECK(parseDiscoveryAnswer(answer, hashOf(OTHER_KEY), vectorNonce()) == 0);
	CHECK(parseDiscoveryAnswer(answer, hashOf(KEY), lan::Nonce{}) == 0);
	CHECK(parseDiscoveryAnswer(answer + "x", hashOf(KEY), vectorNonce()) == 0);
	CHECK(parseDiscoveryAnswer(answer.substr(0, 23), hashOf(KEY), vectorNonce()) == 0);
	// Any changed byte makes it not one
	for (size_t i = 0; i < answer.size(); i++)
	{
		std::string changed = answer;
		changed[i] = static_cast<char>(changed[i] ^ 1);
		CHECK(parseDiscoveryAnswer(changed, hashOf(KEY), vectorNonce()) == 0);
	}
}

// A server on loopback, which answers what the test says
struct Responder
{
	Responder()
	{
		fd = socket(AF_INET, SOCK_DGRAM, 0);
		sockaddr_in address = {};
		address.sin_family = AF_INET;
		address.sin_addr.s_addr = htonl(LOOPBACK);
		socklen_t size = sizeof(address);
		CHECK(bind(fd, reinterpret_cast<sockaddr*>(&address), size) == 0);
		getsockname(fd, reinterpret_cast<sockaddr*>(&address), &size);
		port = ntohs(address.sin_port);
	}
	~Responder() { close(fd); }

	// Empty if there is none
	std::string receive()
	{
		std::this_thread::sleep_for(std::chrono::milliseconds(2));
		char data[256];
		socklen_t size = sizeof(sender);
		const ssize_t length =
			recvfrom(fd, data, sizeof(data), MSG_DONTWAIT, reinterpret_cast<sockaddr*>(&sender), &size);
		return length > 0 ? std::string(data, static_cast<size_t>(length)) : "";
	}

	void send(const std::string& data)
	{
		sendto(fd, data.data(), data.size(), 0, reinterpret_cast<sockaddr*>(&sender), sizeof(sender));
		std::this_thread::sleep_for(std::chrono::milliseconds(2));
	}

	int fd = -1;
	uint16_t port = 0;
	sockaddr_in sender = {};
};

void testSearch()
{
	Responder responder;
	Discovery discovery;
	CHECK(discovery.start({OTHER_KEY, KEY}, {{LOOPBACK, responder.port}}, 1'000));
	const std::string first = responder.receive();
	CHECK(first.size() == 56 && first[6] == 2);

	// False answers before the true one, which they don't hide
	responder.send("GTWY");
	responder.send(answerTo(first, "a key that is not asked for", 8421));
	responder.send(answerTo(first, KEY, 8421) + "x");
	std::string changed = answerTo(first, KEY, 8421);
	changed[7] ^= 1;
	responder.send(changed);
	CHECK(discovery.update(1'010));
	CHECK(discovery.getFound()[1].empty());
	responder.send(answerTo(first, KEY, 8421));
	responder.send(answerTo(first, KEY, 8421));
	CHECK(discovery.update(1'020));
	CHECK(discovery.getFound()[0].empty());
	CHECK(discovery.getFound()[1] == std::vector<Endpoint>({{LOOPBACK, 8421}}));

	// The next ones have their own nonce, and answers to the first still count
	CHECK(discovery.update(1'300));
	const std::string second = responder.receive();
	CHECK(second.size() == first.size() && second.substr(8, 16) != first.substr(8, 16));
	responder.send(answerTo(first, OTHER_KEY, 9000));
	CHECK(discovery.update(1'310));
	CHECK(discovery.getFound()[0] == std::vector<Endpoint>({{LOOPBACK, 9000}}));
	CHECK(discovery.update(2'000));
	CHECK(!responder.receive().empty());
	CHECK(discovery.update(3'000));
	CHECK(responder.receive().empty());

	// Too late
	CHECK(!discovery.update(1'000 + Discovery::DURATION_MS));
	responder.send(answerTo(second, KEY, 9001));
	CHECK(!discovery.update(1'000 + Discovery::DURATION_MS + 1));
	CHECK(discovery.getFound()[1].size() == 1);
	CHECK(!discovery.hasSendFailed());
}

void testCandidates()
{
	Responder responder;
	Discovery discovery;
	CHECK(discovery.start({KEY}, {{LOOPBACK, responder.port}}, 0));
	const std::string answer = answerTo(responder.receive(), KEY, 8421);
	// Only from a local network
	discovery.handleAnswer(answer, 0x08080808);
	discovery.handleAnswer(answer, 0x64400001);
	CHECK(discovery.getFound()[0].empty());
	// The same answer copied from other addresses, up to a limit
	for (uint32_t i = 0; i < 10; i++)
	{
		discovery.handleAnswer(answer, PRIVATE + i);
		discovery.handleAnswer(answer, PRIVATE + i);
	}
	CHECK(discovery.getFound()[0].size() == Discovery::MAX_ENDPOINTS);
	CHECK(discovery.getFound()[0][0] == (Endpoint{PRIVATE, 8421}));

	// Many datagrams don't end it nor keep it in one call
	CHECK(discovery.start({KEY}, {{LOOPBACK, responder.port}}, 0));
	const std::string query = responder.receive();
	for (int i = 0; i < 40; i++)
		responder.send("not an answer");
	responder.send(answerTo(query, KEY, 8421));
	CHECK(discovery.update(1));
	CHECK(discovery.getFound()[0].empty());
	CHECK(discovery.update(2));
	CHECK(discovery.update(3));
	CHECK(discovery.getFound()[0].size() == 1);
}

void testCantAsk()
{
	Discovery discovery;
	CHECK(!discovery.start({}, {{LOOPBACK, 1}}, 0));
	CHECK(!discovery.start(std::vector<std::string>(9, KEY), {{LOOPBACK, 1}}, 0));
	// A question that can't be sent is tried again later
	CHECK(discovery.start({KEY}, {}, 0));
	CHECK(discovery.hasSendFailed());
	CHECK(discovery.update(300));
}

} // namespace

void testDiscovery()
{
	CHECK(psa_crypto_init() == PSA_SUCCESS);
	testPackets();
	testSearch();
	testCandidates();
	testCantAsk();
}
