#include "check.hpp"
#include "pairing.hpp"

#include <psa/crypto.h>

#include <arpa/inet.h>
#include <chrono>
#include <csignal>
#include <functional>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

using State = PairingSession::State;
using Error = PairingSession::Error;

constexpr uint32_t LOOPBACK = 0x7F000001;
constexpr uint32_t PRIVATE = 0xC0A80102;
const std::string NAME = "Desktop";

std::string fromHex(const std::string& hex)
{
	std::string bytes;
	for (size_t i = 0; i + 1 < hex.size(); i += 2)
		bytes += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
	return bytes;
}

template <typename Bytes>
std::string text(const Bytes& bytes)
{
	return std::string(bytes.begin(), bytes.end());
}

template <typename Bytes>
void fill(Bytes& out, const std::string& bytes)
{
	CHECK(bytes.size() == out.size());
	std::copy_n(bytes.begin(), out.size(), out.begin());
}

void pause()
{
	std::this_thread::sleep_for(std::chrono::microseconds(200));
}

// The same as in pairing.test.ts of the server. The console has the private key 01 x 32 and
// the PC 02 x 32.
const std::string DEVICE_PUBLIC = "046ff03b949241ce1dadd43519e6960e0a85b41a69a05c328103aa2bce1594ca16"
	"3c4f753a55bf01dc53f6c0b0c7eee78b40c6ff7d25a96e2282b989cef71c144a";
const std::string PC_PUBLIC = "04550f471003f3df97c3df506ac797f6721fb1a1fb7b8f6f83d224498a65c88e24"
	"136093d7012e509a73715cbd0b00a3cc0ff4b5c01b3ffa196ab1fb327036b8e6";

void testVectors()
{
	pairing::KeyPair device;
	pairing::KeyPair pc;
	lan::Secret devicePrivate;
	lan::Secret pcPrivate;
	devicePrivate.bytes.fill(1);
	pcPrivate.bytes.fill(2);
	CHECK(device.importPrivate(devicePrivate));
	CHECK(pc.importPrivate(pcPrivate));
	CHECK(text(device.getPublicKey()) == fromHex(DEVICE_PUBLIC));
	CHECK(text(pc.getPublicKey()) == fromHex(PC_PUBLIC));

	lan::Secret shared;
	lan::Secret other;
	CHECK(device.agree(pc.getPublicKey(), shared));
	CHECK(pc.agree(device.getPublicKey(), other));
	CHECK(text(shared.bytes) == fromHex("eb459a6b30d70eb4c0ddcd34ea96ed59e8f8d1843c22dd895ab603aa13d9a81d"));
	CHECK(other.bytes == shared.bytes);

	pairing::Exchange exchange;
	exchange.devicePublic = device.getPublicKey();
	exchange.pcPublic = pc.getPublicKey();
	fill(exchange.deviceNonce, fromHex("000102030405060708090a0b0c0d0e0f"));
	fill(exchange.pcNonce, fromHex("101112131415161718191a1b1c1d1e1f"));

	pairing::Hash commitment;
	CHECK(pairing::getCommitment(exchange.devicePublic, exchange.deviceNonce, commitment));
	CHECK(text(commitment) == fromHex("bf3f9b18967335ba53defbaf09c8ccf9b3807178325f57b90db6bc61a22b3a7f"));

	pairing::Secrets secrets;
	CHECK(pairing::deriveSecrets(shared, exchange, secrets));
	CHECK(text(secrets.root.bytes) == fromHex("9c0312cc2754784d95e2ae34864780554633e01be2a4cbe059473d89792815ce"));
	CHECK(secrets.pin == "122042");
	CHECK(secrets.key == "a3e24ac84c25c3c0201030f8057caf42a22900fb9036004682a41a903cc67e42");
	CHECK(text(secrets.deviceMac.bytes) == fromHex("dbf7f190ef0ccab7f79615cfa4d7958852e3104d609f7cb4ffe3df2022dcf26c"));
	pairing::Hash pcMac;
	CHECK(pairing::getPcMac(secrets.root, NAME, pcMac));
	CHECK(text(pcMac) == fromHex("302e61885cbfa2daa52093dcacbb60bb0ef757512bc0de358cc5a1d514a3e5f5"));
	CHECK(!pairing::getPcMac(secrets.root, std::string(97, 'x'), pcMac));

	// A PIN keeps its leading zeros
	fill(exchange.pcNonce, fromHex("0000006c1415161718191a1b1c1d1e1f"));
	CHECK(pairing::deriveSecrets(shared, exchange, secrets));
	CHECK(secrets.pin == "007440");
	secrets.wipe();
	CHECK(secrets.pin.empty() && secrets.key.empty() && secrets.root.bytes == lan::Secret().bytes);

	// What is not a point of the curve
	pairing::PublicKey point = pc.getPublicKey();
	point[64] ^= 1;
	CHECK(!device.agree(point, other));
	point = pc.getPublicKey();
	point[0] = static_cast<uint8_t>(0x06 + (point[64] & 1));
	CHECK(!device.agree(point, other));
	CHECK(!device.agree(pairing::PublicKey{}, other));

	std::array<uint8_t, 32> first = {};
	std::array<uint8_t, 32> second = {};
	CHECK(pairing::isSameHash(first.data(), second.data()));
	// The second half counts too
	second[31] = 1;
	CHECK(!pairing::isSameHash(first.data(), second.data()));
}

// A server of the search on loopback, which answers what the test says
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

std::string answerTo(const std::string& query, uint16_t port, const std::string& name)
{
	std::string answer = "GTWY\x01\x04";
	answer += static_cast<char>(port >> 8);
	answer += static_cast<char>(port);
	answer += query.substr(6, 16);
	answer += static_cast<char>(name.size());
	return answer + name;
}

void testSearch()
{
	Responder responder;
	PairingSearch search;
	CHECK(search.start({{LOOPBACK, responder.port}}, 1'000));
	const std::string first = responder.receive();
	CHECK(first.size() == 128);
	CHECK(first.starts_with("GTWY\x01\x03"));
	CHECK(first.substr(22) == std::string(106, '\0'));

	const std::string answer = answerTo(first, 8422, NAME);
	responder.send(answer + "x");
	responder.send(answer.substr(0, answer.size() - 1));
	responder.send(answer.substr(0, 24));
	responder.send(answerTo(first, 0, NAME));
	responder.send(answerTo(first, 8422, ""));
	responder.send(answerTo(first, 8422, "a\nb"));
	responder.send(answerTo(first, 8422, std::string(33, 'a')));
	// Not the nonce of a question
	std::string other = answer;
	other[10] = static_cast<char>(other[10] ^ 1);
	responder.send(other);
	std::string wrongType = answer;
	wrongType[5] = 2;
	responder.send(wrongType);
	CHECK(search.update(1'010));
	CHECK(search.getFound().empty());

	responder.send(answer);
	responder.send(answerTo(first, 8422, "Another name"));
	CHECK(search.update(1'020));
	CHECK(search.getFound().size() == 1);
	CHECK(search.getFound()[0].endpoint == (Endpoint{LOOPBACK, 8422}));
	CHECK(search.getFound()[0].name == NAME);

	// The next ones have their own nonce, and answers to the first still count
	CHECK(search.update(1'300));
	const std::string second = responder.receive();
	CHECK(second.size() == 128 && second.substr(6, 16) != first.substr(6, 16));
	responder.send(answerTo(first, 9000, "First"));
	responder.send(answerTo(second, 9001, "Second"));
	CHECK(search.update(1'310));
	CHECK(search.getFound().size() == 3);
	CHECK(search.update(2'000));
	CHECK(!responder.receive().empty());
	CHECK(search.update(3'000));
	CHECK(responder.receive().empty());

	// Only from a local network, and up to a limit
	search.handleAnswer(answerTo(first, 1, NAME), 0x08080808);
	search.handleAnswer(answerTo(first, 2, NAME), 0x64400001);
	CHECK(search.getFound().size() == 3);
	for (uint32_t i = 0; i < 10; i++)
		search.handleAnswer(answerTo(first, 8422, NAME), PRIVATE + i);
	CHECK(search.getFound().size() == PairingSearch::MAX_PCS);

	// Too late
	CHECK(!search.update(1'000 + PairingSearch::DURATION_MS));
	CHECK(!search.update(1'000 + PairingSearch::DURATION_MS + 1));
	CHECK(!search.hasSendFailed());

	// Many datagrams don't keep it in one call
	CHECK(search.start({{LOOPBACK, responder.port}}, 0));
	CHECK(search.getFound().empty());
	const std::string query = responder.receive();
	for (int i = 0; i < 20; i++)
		responder.send("not an answer");
	responder.send(answerTo(query, 8422, NAME));
	CHECK(search.update(1));
	CHECK(search.getFound().empty());
	CHECK(search.update(2));
	CHECK(search.getFound().size() == 1);

	// A question that can't be sent is tried again later
	CHECK(search.start({}, 0));
	CHECK(search.hasSendFailed());
	CHECK(search.update(300));
}

// The PC on the other side of one connection
struct Pc
{
	Pc()
	{
		listener = socket(AF_INET, SOCK_STREAM, 0);
		sockaddr_in address = {};
		address.sin_family = AF_INET;
		address.sin_addr.s_addr = htonl(LOOPBACK);
		socklen_t size = sizeof(address);
		CHECK(bind(listener, reinterpret_cast<sockaddr*>(&address), size) == 0 && listen(listener, 4) == 0);
		getsockname(listener, reinterpret_cast<sockaddr*>(&address), &size);
		port = ntohs(address.sin_port);
		CHECK(keys.generate());
		CHECK(lan::getRandom(exchange.pcNonce.data(), exchange.pcNonce.size()));
		exchange.pcPublic = keys.getPublicKey();
	}
	~Pc()
	{
		leave();
		close(listener);
	}

	void leave()
	{
		if (fd >= 0)
			close(fd);
		fd = -1;
		hasLeft = true;
	}

	static bool isReadable(int socketFd)
	{
		pollfd item = {socketFd, POLLIN, 0};
		return poll(&item, 1, 0) > 0;
	}

	void update()
	{
		if (hasLeft)
			return;
		if (fd < 0)
		{
			if (!isReadable(listener))
				return;
			fd = accept(listener, nullptr, nullptr);
			// So that each send goes on its own
			const int isOn = 1;
			setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &isOn, sizeof(isOn));
		}
		if (!isReadable(fd))
			return;
		char data[512];
		const ssize_t size = recv(fd, data, sizeof(data), 0);
		if (size <= 0)
		{
			isClosedByConsole = true;
			return;
		}
		received.append(data, static_cast<size_t>(size));
	}

	void send(const std::string& data)
	{
		CHECK(::send(fd, data.data(), data.size(), 0) == static_cast<ssize_t>(data.size()));
	}

	std::string m2() const { return text(exchange.pcPublic) + text(exchange.pcNonce); }

	// Once M3 is here, as the server does it
	void derive()
	{
		CHECK(received.size() == 38 + 81);
		fill(exchange.devicePublic, received.substr(38, 65));
		fill(exchange.deviceNonce, received.substr(38 + 65));
		pairing::Hash commitment;
		CHECK(pairing::getCommitment(exchange.devicePublic, exchange.deviceNonce, commitment));
		CHECK(received.substr(0, 38) == "GTWY\x01\x05" + text(commitment));
		lan::Secret shared;
		CHECK(keys.agree(exchange.devicePublic, shared));
		CHECK(pairing::deriveSecrets(shared, exchange, secrets));
	}

	std::string m4(const std::string& name) const
	{
		pairing::Hash mac;
		CHECK(pairing::getPcMac(secrets.root, name, mac));
		return static_cast<char>(name.size()) + name + text(mac);
	}

	int listener = -1;
	int fd = -1;
	uint16_t port = 0;
	pairing::KeyPair keys;
	pairing::Exchange exchange;
	pairing::Secrets secrets;
	std::string received;
	bool hasLeft = false;
	bool isClosedByConsole = false;
};

// A session with a PC, on a made up clock that only moves when the test says
struct Pairing
{
	Pairing() { session.start({LOOPBACK, pc.port}, now); }

	// Until it is true, or for a while if it never is
	bool run(const std::function<bool()>& condition)
	{
		for (int i = 0; i < 2'000 && !condition(); i++)
		{
			pc.update();
			session.update(now);
			pause();
		}
		return condition();
	}

	// For long enough for what is on its way to arrive
	void settle()
	{
		for (int i = 0; i < 20; i++)
		{
			pc.update();
			session.update(now);
			pause();
		}
	}

	bool reaches(State state)
	{
		return run([this, state] { return session.getState() == state; });
	}

	// Up to the PIN
	void showPin()
	{
		CHECK(run([this] { return pc.received.size() >= 38; }));
		pc.send(pc.m2());
		CHECK(reaches(State::ShowingPin));
		CHECK(run([this] { return pc.received.size() >= 38 + 81; }));
		pc.derive();
	}

	void accept()
	{
		showPin();
		pc.send(pc.m4(NAME));
		CHECK(reaches(State::Accepted));
	}

	// Failed, without anything left of it
	bool fails(Error error)
	{
		return reaches(State::Failed) && session.getError() == error && session.getKey().empty()
			&& session.getPin().empty() && session.getName().empty() && !session.isOpen();
	}

	Pc pc;
	PairingSession session;
	uint64_t now = 1'000;
};

void testWholePairing()
{
	Pairing pairing;
	CHECK(pairing.session.getState() == State::Connecting);
	CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38; }));
	CHECK(pairing.session.getState() == State::Exchanging);
	// M2 in parts
	const std::string m2 = pairing.pc.m2();
	pairing.pc.send(m2.substr(0, 1));
	pairing.settle();
	pairing.pc.send(m2.substr(1, 70));
	pairing.settle();
	CHECK(pairing.session.getState() == State::Exchanging);
	CHECK(pairing.session.getPin().empty());
	CHECK(pairing.pc.received.size() == 38);
	pairing.pc.send(m2.substr(71));
	CHECK(pairing.reaches(State::ShowingPin));
	CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38 + 81; }));
	pairing.pc.derive();
	CHECK(pairing.session.getPin() == pairing.pc.secrets.pin);
	CHECK(!pairing.session.finish());

	// M4 in parts
	const std::string m4 = pairing.pc.m4(NAME);
	for (const std::string& part : {m4.substr(0, 1), m4.substr(1, 3), m4.substr(4, m4.size() - 5)})
	{
		pairing.pc.send(part);
		pairing.settle();
		CHECK(pairing.session.getState() == State::ShowingPin);
		CHECK(pairing.session.getKey().empty() && pairing.session.getName().empty());
	}
	pairing.pc.send(m4.substr(m4.size() - 1));
	CHECK(pairing.reaches(State::Accepted));
	CHECK(pairing.session.getName() == NAME);
	CHECK(pairing.session.getKey() == pairing.pc.secrets.key);

	// M5 only once it is asked for
	pairing.now += 100'000'000;
	pairing.settle();
	CHECK(pairing.session.getState() == State::Accepted);
	CHECK(pairing.pc.received.size() == 38 + 81);
	CHECK(pairing.session.finish());
	CHECK(!pairing.session.finish());
	CHECK(pairing.reaches(State::Done));
	CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38 + 81 + 32; }));
	CHECK(pairing.pc.received.substr(38 + 81) == text(pairing.pc.secrets.deviceMac.bytes));
	// It waits for the PC to close
	CHECK(pairing.session.isOpen());
	pairing.pc.leave();
	CHECK(pairing.run([&] { return !pairing.session.isOpen(); }));
	CHECK(pairing.session.getState() == State::Done);
	CHECK(pairing.session.getKey() == pairing.pc.secrets.key);

	// A PC that does not close is not waited for long
	Pairing slow;
	slow.accept();
	slow.session.finish();
	CHECK(slow.reaches(State::Done));
	slow.now += PairingSession::LINGER_MS - 1;
	slow.settle();
	CHECK(slow.session.isOpen());
	slow.now++;
	slow.settle();
	CHECK(!slow.session.isOpen());
	CHECK(slow.session.getState() == State::Done);

	// Each connection has its own keys and nonce
	Pairing other;
	CHECK(other.run([&] { return other.pc.received.size() >= 38; }));
	CHECK(other.pc.received.substr(0, 38) != slow.pc.received.substr(0, 38));
}

void testBadPc()
{
	// Not a point of the curve
	{
		Pairing pairing;
		CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38; }));
		std::string m2 = pairing.pc.m2();
		m2[64] = static_cast<char>(m2[64] ^ 1);
		pairing.pc.send(m2);
		CHECK(pairing.fails(Error::Invalid));
	}
	// A byte more after M2
	{
		Pairing pairing;
		CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38; }));
		pairing.pc.send(pairing.pc.m2() + "x");
		CHECK(pairing.fails(Error::Invalid));
	}
	// Any change to M4, and more or less than it has to be
	const std::function<std::string(const Pc&)> wrong[] = {
		[](const Pc& pc) { std::string m4 = pc.m4(NAME); m4.back() = static_cast<char>(m4.back() ^ 1); return m4; },
		[](const Pc& pc) { std::string m4 = pc.m4(NAME); m4[m4.size() - 32] ^= 1; return m4; },
		[](const Pc& pc) { std::string m4 = pc.m4(NAME); m4[1] = 'd'; return m4; },
		[](const Pc& pc) { return pc.m4(NAME) + "x"; },
		[](const Pc&) { return std::string(1, '\0'); },
		[](const Pc&) { return std::string(1, static_cast<char>(97)); },
		// With its MAC, but it can't be shown
		[](const Pc& pc) { return pc.m4("a\nb"); },
		[](const Pc& pc) { return pc.m4(std::string(33, 'a')); },
	};
	for (const auto& message : wrong)
	{
		Pairing pairing;
		pairing.showPin();
		pairing.pc.send(message(pairing.pc));
		CHECK(pairing.fails(Error::Invalid));
	}
	// Something after M4
	{
		Pairing pairing;
		pairing.accept();
		pairing.pc.send("x");
		CHECK(pairing.fails(Error::Invalid));
	}
}

void testClosedPc()
{
	{
		Pairing pairing;
		CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38; }));
		pairing.pc.leave();
		CHECK(pairing.fails(Error::Closed));
	}
	{
		Pairing pairing;
		pairing.showPin();
		pairing.pc.leave();
		CHECK(pairing.fails(Error::Closed));
	}
	{
		Pairing pairing;
		pairing.accept();
		pairing.pc.leave();
		CHECK(pairing.fails(Error::Closed));
	}
	// Left just before the key was saved
	{
		Pairing pairing;
		pairing.accept();
		pairing.pc.leave();
		std::this_thread::sleep_for(std::chrono::milliseconds(2));
		CHECK(pairing.session.finish());
		CHECK(pairing.fails(Error::Closed));
	}
	uint16_t closedPort;
	{
		closedPort = Pc().port;
	}
	PairingSession session;
	CHECK(session.getState() == State::Failed);
	session.start({LOOPBACK, closedPort}, 0);
	for (int i = 0; i < 2'000 && session.update(0) != State::Failed; i++)
		pause();
	CHECK(session.getError() == Error::Refused);
}

void testSilentPc()
{
	{
		Pairing pairing;
		CHECK(pairing.run([&] { return pairing.pc.received.size() >= 38; }));
		pairing.now += PairingSession::EXCHANGE_TIMEOUT_MS - 1;
		pairing.settle();
		CHECK(pairing.session.getState() == State::Exchanging);
		pairing.now++;
		CHECK(pairing.fails(Error::Timeout));
	}
	{
		Pairing pairing;
		pairing.showPin();
		pairing.now += PairingSession::PIN_TIMEOUT_MS - 1;
		pairing.settle();
		CHECK(pairing.session.getState() == State::ShowingPin);
		pairing.now++;
		CHECK(pairing.fails(Error::Timeout));
	}
	// Starting again forgets the previous one
	Pairing pairing;
	pairing.accept();
	pairing.session.start({LOOPBACK, pairing.pc.port}, pairing.now);
	CHECK(pairing.session.getState() == State::Connecting);
	CHECK(pairing.session.getKey().empty() && pairing.session.getPin().empty() && pairing.session.getName().empty());
	pairing.session.reset();
	CHECK(pairing.session.getState() == State::Failed);
	CHECK(pairing.session.getError() == Error::None);
}

} // namespace

void testPairing()
{
	// A PC that closes must not end the tests
	signal(SIGPIPE, SIG_IGN);
	CHECK(psa_crypto_init() == PSA_SUCCESS);
	testVectors();
	testSearch();
	testWholePairing();
	testBadPc();
	testClosedPc();
	testSilentPc();
}
