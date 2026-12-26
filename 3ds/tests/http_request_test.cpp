#include "check.hpp"
#include "http_request.hpp"

#include <chrono>
#include <csignal>
#include <netinet/in.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

// Listens on a free port of this PC
struct TestServer
{
	TestServer()
	{
		fd = socket(AF_INET, SOCK_STREAM, 0);
		sockaddr_in address = {};
		address.sin_family = AF_INET;
		address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
		socklen_t size = sizeof(address);
		CHECK(bind(fd, reinterpret_cast<sockaddr*>(&address), size) == 0);
		CHECK(listen(fd, 1) == 0);
		CHECK(getsockname(fd, reinterpret_cast<sockaddr*>(&address), &size) == 0);
		config = {INADDR_LOOPBACK, ntohs(address.sin_port), "secret"};
	}
	~TestServer() { close(fd); }

	int fd;
	Config config;
};

void sleepMs(int ms)
{
	std::this_thread::sleep_for(std::chrono::milliseconds(ms));
}

void waitUntilFinished(HttpRequest& request)
{
	int updates = 0;
	while (!request.update(0) && ++updates < 5000)
		sleepMs(1);
	CHECK(updates < 5000);
}

// Sends the response in two parts, to check that it is not expected at once
HttpError request(HttpRequest& http, const std::string& response, size_t split = 0, std::string* received = nullptr)
{
	TestServer server;
	std::thread thread([&] {
		const int client = accept(server.fd, nullptr, nullptr);
		std::string text;
		char part[1024];
		while (text.find("\r\n\r\n") == std::string::npos)
		{
			const ssize_t size = recv(client, part, sizeof(part), 0);
			if (size <= 0)
				break;
			text.append(part, static_cast<size_t>(size));
		}
		if (received)
			*received = text;

		send(client, response.data(), split, 0);
		if (split > 0)
			sleepMs(20);
		size_t sent = split;
		while (sent < response.size())
		{
			const ssize_t size = send(client, response.data() + sent, response.size() - sent, 0);
			if (size <= 0)
				break;
			sent += static_cast<size_t>(size);
		}
		close(client);
	});

	http.start(server.config, "/api/repos", 0);
	waitUntilFinished(http);
	const HttpError error = http.getError();
	thread.join();
	return error;
}

std::string respond(const std::string& body)
{
	return "HTTP/1.1 200 OK\r\nContent-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
}

void testResponses()
{
	HttpRequest http;
	std::string received;
	CHECK(request(http, respond("{}"), 0, &received) == HttpError::None);
	CHECK(http.getStatus() == 200 && http.getBody() == "{}");
	CHECK(received.starts_with("GET /api/repos HTTP/1.1\r\nHost: 127.0.0.1:"));
	CHECK(received.find("\r\nAuthorization: Bearer secret\r\n") != std::string::npos);

	for (size_t split = 1; split < respond("{}").size(); split++)
		CHECK(request(http, respond("{}"), split) == HttpError::None && http.getBody() == "{}");

	CHECK(request(http, "HTTP/1.1 401 Unauthorized\r\ncontent-length:  3 \r\n\r\nabc") == HttpError::None);
	CHECK(http.getStatus() == 401 && http.getBody() == "abc");
	CHECK(request(http, respond("")) == HttpError::None && http.getBody().empty());

	const std::string biggest(HttpRequest::MAX_BODY_BYTES, 'x');
	CHECK(request(http, respond(biggest)) == HttpError::None && http.getBody() == biggest);
}

void testBadResponses()
{
	HttpRequest http;
	CHECK(request(http, respond(std::string(HttpRequest::MAX_BODY_BYTES + 1, 'x'))) == HttpError::ResponseTooLarge);
	CHECK(http.getBody().empty());
	CHECK(request(http, "HTTP/1.1 200 OK\r\nContent-Length: 99999999999999999999\r\n\r\n") == HttpError::InvalidResponse);
	CHECK(request(http, "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n") == HttpError::InvalidResponse);
	CHECK(request(http, "HTTP/1.1 200 OK\r\n\r\n{}") == HttpError::InvalidResponse);
	CHECK(request(http, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n") == HttpError::InvalidResponse);
	CHECK(request(http, "SSH-2.0-OpenSSH\r\n\r\n") == HttpError::InvalidResponse);
	CHECK(request(http, "HTTP/1.1 200 OK\r\nX: " + std::string(20000, 'x')) == HttpError::InvalidResponse);
	CHECK(request(http, "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc") == HttpError::ConnectionLost);
	CHECK(request(http, "") == HttpError::ConnectionLost);
}

void testConnection()
{
	HttpRequest http;
	Config closedPort;
	{
		TestServer server;
		closedPort = server.config;
	}
	http.start(closedPort, "/", 0);
	waitUntilFinished(http);
	CHECK(http.getError() == HttpError::CannotConnect && !http.getErrorDetail().empty());

	// It accepts the connection but never answers
	TestServer server;
	http.start(server.config, "/", 1000);
	CHECK(!http.update(1000));
	sleepMs(20);
	CHECK(!http.update(1000));
	CHECK(!http.update(30'999));
	CHECK(http.update(31'000));
	CHECK(http.getError() == HttpError::Timeout);

	// Cancelled halfway
	http.start(server.config, "/", 0);
	http.reset();
	CHECK(!http.update(0));
}

} // namespace

void testHttpRequest()
{
	signal(SIGPIPE, SIG_IGN);
	testResponses();
	testBadResponses();
	testConnection();
}
