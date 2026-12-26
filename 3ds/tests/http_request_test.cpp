#include "check.hpp"
#include "http_request.hpp"
#include "socket_stream.hpp"

#include <algorithm>
#include <chrono>
#include <csignal>
#include <netinet/in.h>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

const Config CONFIG = {0x64400001, 8420, "secret", ""};

// Gives the response in parts, to check that it is not expected at once
struct FakeStream : Stream
{
	StreamResult read(char* data, size_t size) override
	{
		if (isWaiting)
		{
			isWaiting = false;
			return {StreamResult::State::Pending};
		}
		if (response.empty())
			return end;
		size = std::min({size, response.size(), partSize});
		response.copy(data, size);
		response.erase(0, size);
		isWaiting = true;
		return {StreamResult::State::Done, size};
	}

	StreamResult write(const char* data, size_t size) override
	{
		size = std::min(size, partSize);
		sent.append(data, size);
		return {StreamResult::State::Done, size};
	}

	std::string response;
	std::string sent;
	size_t partSize = SIZE_MAX;
	bool isWaiting = false;
	StreamResult end = {StreamResult::State::Closed};
};

void sleepMs(int ms)
{
	std::this_thread::sleep_for(std::chrono::milliseconds(ms));
}

HttpError request(HttpRequest& http, FakeStream& stream, const std::string& etag = "")
{
	http.start(stream, CONFIG, "/api/repos", etag, 0);
	int updates = 0;
	while (!http.update(0) && ++updates < 1'000'000)
		;
	CHECK(updates < 1'000'000);
	return http.getError();
}

HttpError request(HttpRequest& http, const std::string& response, size_t partSize = SIZE_MAX)
{
	FakeStream stream;
	stream.response = response;
	stream.partSize = partSize;
	return request(http, stream);
}

std::string respond(const std::string& body)
{
	return "HTTP/1.1 200 OK\r\nContent-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
}

void testResponses()
{
	HttpRequest http;
	FakeStream stream;
	stream.response = respond("{}");
	CHECK(request(http, stream) == HttpError::None);
	CHECK(http.getStatus() == 200 && http.getBody() == "{}");
	CHECK(stream.sent == "GET /api/repos HTTP/1.1\r\nHost: 100.64.0.1:8420\r\nAuthorization: Bearer secret\r\n"
		"Accept: application/json\r\n\r\n");

	for (size_t partSize = 1; partSize < respond("{}").size(); partSize++)
		CHECK(request(http, respond("{}"), partSize) == HttpError::None && http.getBody() == "{}");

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

void testReuse()
{
	HttpRequest http;
	FakeStream stream;
	stream.response = "HTTP/1.1 200 OK\r\nETag: W/\"2-abc\"\r\nContent-Length: 2\r\n\r\n{}";
	CHECK(request(http, stream) == HttpError::None && http.canReuseStream());
	CHECK(http.getEtag() == "W/\"2-abc\"");

	// The length is the one of the content, which is not sent
	stream.sent.clear();
	stream.response = "HTTP/1.1 304 Not Modified\r\nContent-Length: 2\r\n\r\n";
	CHECK(request(http, stream, "W/\"2-abc\"") == HttpError::None && http.canReuseStream());
	CHECK(http.getStatus() == 304 && http.getBody().empty());
	CHECK(stream.sent.find("\r\nIf-None-Match: W/\"2-abc\"\r\n") != std::string::npos);

	CHECK(request(http, "HTTP/1.1 304 Not Modified\r\n\r\n") == HttpError::None && http.canReuseStream());
	CHECK(request(http, "HTTP/1.1 200 OK\r\nConnection: Close\r\nContent-Length: 0\r\n\r\n") == HttpError::None);
	CHECK(!http.canReuseStream());
	CHECK(request(http, "HTTP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n") == HttpError::None && !http.canReuseStream());
	CHECK(request(http, respond("{}") + "HTTP") == HttpError::None && !http.canReuseStream());
	CHECK(request(http, "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{}") == HttpError::ConnectionLost);
	CHECK(!http.canReuseStream() && http.hasResponse());

	// It could not be sent back
	CHECK(request(http, "HTTP/1.1 200 OK\r\nETag: a\nX: b\r\nContent-Length: 0\r\n\r\n") == HttpError::None);
	CHECK(http.getEtag().empty());
}

void testTimeouts()
{
	HttpRequest http;
	FakeStream stream;
	stream.end = {StreamResult::State::Pending};
	http.start(stream, CONFIG, "/", "", 1000);
	CHECK(!http.update(1000));
	CHECK(!http.update(30'999));
	CHECK(http.update(31'000));
	CHECK(http.getError() == HttpError::Timeout && !http.hasResponse());

	// While it advances, there is no limit
	stream.response = respond(std::string(100, 'x'));
	stream.partSize = 1;
	uint64_t now = 0;
	http.start(stream, CONFIG, "/", "", now);
	while (!http.update(now))
		now += 5000;
	CHECK(http.getError() == HttpError::None && now > 60'000);

	stream.response = "HTTP/1.1";
	stream.partSize = SIZE_MAX;
	stream.isWaiting = false;
	http.start(stream, CONFIG, "/", "", 0);
	http.update(0);
	CHECK(!http.update(14'999));
	CHECK(http.update(15'000) && http.getError() == HttpError::Timeout);

	// Cancelled halfway
	http.start(stream, CONFIG, "/", "", 0);
	http.reset();
	CHECK(!http.update(0));
}

StreamResult waitUntilConnected(SocketStream& stream)
{
	StreamResult result = stream.isConnected();
	for (int i = 0; i < 1000 && result.state == StreamResult::State::Pending; i++)
	{
		sleepMs(1);
		result = stream.isConnected();
	}
	return result;
}

void testSocketStream()
{
	const int server = socket(AF_INET, SOCK_STREAM, 0);
	sockaddr_in address = {};
	address.sin_family = AF_INET;
	address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	socklen_t size = sizeof(address);
	CHECK(bind(server, reinterpret_cast<sockaddr*>(&address), size) == 0 && listen(server, 1) == 0);
	CHECK(getsockname(server, reinterpret_cast<sockaddr*>(&address), &size) == 0);
	const uint16_t port = ntohs(address.sin_port);
	{
		SocketStream stream;
		CHECK(stream.start(INADDR_LOOPBACK, port));
		CHECK(waitUntilConnected(stream).state == StreamResult::State::Done);
		const int client = accept(server, nullptr, nullptr);
		char data[4] = {};
		CHECK(stream.read(data, 4).state == StreamResult::State::Pending);
		CHECK(stream.write("abc", 3).bytes == 3 && recv(client, data, 4, 0) == 3 && data[2] == 'c');
		CHECK(send(client, "de", 2, 0) == 2);
		sleepMs(20);
		CHECK(stream.read(data, 4).bytes == 2 && data[0] == 'd');
		close(client);
		sleepMs(20);
		CHECK(stream.read(data, 4).state == StreamResult::State::Closed);
	}
	close(server);

	SocketStream refused;
	CHECK(!refused.start(INADDR_LOOPBACK, port)
		|| (waitUntilConnected(refused).state == StreamResult::State::Done
			&& refused.write("a", 1).state == StreamResult::State::Failed));
}

} // namespace

void testHttpRequest()
{
	signal(SIGPIPE, SIG_IGN);
	testResponses();
	testBadResponses();
	testReuse();
	testTimeouts();
	testSocketStream();
}
