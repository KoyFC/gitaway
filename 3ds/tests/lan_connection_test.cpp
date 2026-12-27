#include "check.hpp"
#include "lan_connection.hpp"
#include "tls_server.hpp"

#include <psa/crypto.h>

#include <arpa/inet.h>
#include <chrono>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

const std::string KEY = "gitaway-test-key-of-the-lan-vectors-0000000";
constexpr uint32_t LOOPBACK = 0x7F000001;

// A listener on loopback, which does nothing by itself
struct Listener
{
	Listener()
	{
		fd = socket(AF_INET, SOCK_STREAM, 0);
		sockaddr_in address = {};
		address.sin_family = AF_INET;
		address.sin_addr.s_addr = htonl(LOOPBACK);
		socklen_t size = sizeof(address);
		CHECK(bind(fd, reinterpret_cast<sockaddr*>(&address), size) == 0 && listen(fd, 4) == 0);
		getsockname(fd, reinterpret_cast<sockaddr*>(&address), &size);
		port = ntohs(address.sin_port);
	}
	~Listener() { close(fd); }

	Endpoint getEndpoint() const { return {LOOPBACK, port}; }

	int fd = -1;
	uint16_t port = 0;
};

bool isReadable(int fd)
{
	pollfd item = {fd, POLLIN, 0};
	return poll(&item, 1, 0) > 0;
}

// What is on the other side of one connection
enum class Kind
{
	Computer,
	OtherKey,
	// Not TLS: it answers like a web server, whatever it gets
	Plain,
};

struct Peer
{
	Peer(const Listener& listener, Kind kind) : listener(listener), kind(kind),
		tls(kind == Kind::OtherKey ? "another key" : KEY) {}
	~Peer()
	{
		if (fd >= 0)
			close(fd);
	}

	void update()
	{
		if (fd < 0)
		{
			if (isReadable(listener.fd))
				fd = accept(listener.fd, nullptr, nullptr);
			return;
		}
		if (!isReadable(fd))
			return;
		char data[2048];
		const ssize_t size = recv(fd, data, sizeof(data), 0);
		if (size <= 0)
			return;
		received.append(data, static_cast<size_t>(size));
		if (kind == Kind::Plain)
		{
			const std::string answer = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
			send(fd, answer.data(), answer.size(), 0);
			return;
		}
		tls.input.append(data, static_cast<size_t>(size));
		for (int i = 0; i < 8; i++)
			tls.update();
		send(fd, tls.output.data(), tls.output.size(), 0);
		tls.output.clear();
		// As the server does after a handshake that fails
		if (tls.hasFailed)
			shutdown(fd, SHUT_WR);
	}

	const Listener& listener;
	Kind kind;
	TlsServer tls;
	int fd = -1;
	std::string received;
};

struct Result
{
	LanConnection::Status status;
	// In the milliseconds of the made up clock
	uint64_t time;
};

// The clock goes a millisecond in each turn, much faster than the real one
Result connect(LanConnection& connection, const std::vector<Endpoint>& addresses, std::vector<Peer*> peers)
{
	uint64_t now = 0;
	connection.start(addresses, KEY, now);
	LanConnection::Status status = connection.update(now);
	while (status == LanConnection::Status::Pending && now < 100'000)
	{
		for (Peer* peer : peers)
			peer->update();
		std::this_thread::sleep_for(std::chrono::microseconds(100));
		status = connection.update(++now);
	}
	return {status, now};
}

void testTheOneThatHasTheKey()
{
	Listener silent;
	Listener plain;
	Listener other;
	Listener computer;
	Peer plainPeer(plain, Kind::Plain);
	Peer otherPeer(other, Kind::OtherKey);
	Peer computerPeer(computer, Kind::Computer);
	LanConnection connection;
	const Result result = connect(connection,
		{silent.getEndpoint(), plain.getEndpoint(), other.getEndpoint(), computer.getEndpoint()},
		{&plainPeer, &otherPeer, &computerPeer});
	CHECK(result.status == LanConnection::Status::Connected);
	CHECK(connection.getEndpoint() == computer.getEndpoint());
	CHECK(connection.getStream() != nullptr);
	// The silent one only holds it for the time of a handshake
	CHECK(result.time >= LanConnection::HANDSHAKE_TIMEOUT_MS);
	// The others only got the start of a handshake, never a request
	for (const Peer* peer : {&plainPeer, &otherPeer})
	{
		CHECK(!peer->received.empty());
		CHECK(peer->received.find("HTTP") == std::string::npos);
		CHECK(peer->received.find(KEY) == std::string::npos);
		CHECK(peer->tls.decrypted.empty());
	}
}

void testNoneHasIt()
{
	Listener plain;
	Peer plainPeer(plain, Kind::Plain);
	LanConnection connection;
	CHECK(connect(connection, {plain.getEndpoint()}, {&plainPeer}).status == LanConnection::Status::Failed);
	// What it sends may look like the start of a record that never ends
	CHECK(connection.getError() == LanConnection::Error::Rejected
		|| connection.getError() == LanConnection::Error::Timeout);
	CHECK(connection.getStream() == nullptr);
	CHECK(plainPeer.received.find("HTTP") == std::string::npos);

	Listener other;
	Peer otherPeer(other, Kind::OtherKey);
	CHECK(connect(connection, {other.getEndpoint()}, {&otherPeer}).status == LanConnection::Status::Failed);
	CHECK(connection.getError() == LanConnection::Error::Rejected
		|| connection.getError() == LanConnection::Error::Closed);

	Listener silent;
	CHECK(connect(connection, {silent.getEndpoint()}, {}).status == LanConnection::Status::Failed);
	CHECK(connection.getError() == LanConnection::Error::Timeout);

	uint16_t closedPort;
	{
		closedPort = Listener().port;
	}
	CHECK(connect(connection, {{LOOPBACK, closedPort}}, {}).status == LanConnection::Status::Failed);
	CHECK(connection.getError() == LanConnection::Error::Refused);
	CHECK(connect(connection, {}, {}).status == LanConnection::Status::Failed);
}

} // namespace

void testLanConnection()
{
	CHECK(psa_crypto_init() == PSA_SUCCESS);
	testTheOneThatHasTheKey();
	testNoneHasIt();
}
