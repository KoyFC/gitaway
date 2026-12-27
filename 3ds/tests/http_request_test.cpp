#include "api.hpp"
#include "check.hpp"
#include "http_request.hpp"
#include "socket_stream.hpp"
#include "write_outcome.hpp"

#include <algorithm>
#include <chrono>
#include <csignal>
#include <netinet/in.h>
#include <optional>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

const Computer CONFIG = {"PC", 0x64400001, 8420, "secret"};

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
		if (writeResult)
			return *writeResult;
		return {StreamResult::State::Done, size};
	}

	bool isPendingWriteEmpty() const override { return isPendingEmpty; }

	std::string response;
	std::string sent;
	size_t partSize = SIZE_MAX;
	bool isWaiting = false;
	StreamResult end = {StreamResult::State::Closed};
	// If set, write() takes the bytes but returns this
	std::optional<StreamResult> writeResult;
	bool isPendingEmpty = true;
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

HttpError post(HttpRequest& http, FakeStream& stream, const std::string& body = "{}")
{
	http.start(stream, CONFIG, "/api/stage", "W/\"etag\"", 0, body);
	int updates = 0;
	while (!http.update(0) && ++updates < 1'000'000)
		;
	CHECK(updates < 1'000'000);
	return http.getError();
}

WriteOutcome getOutcome(const HttpRequest& http)
{
	return getWriteOutcome(http.getError() == HttpError::None, http.hasSent(), http.getStatus());
}

void testPost()
{
	const std::string body = "{\"message\":\"\u00f1\u20ac\"}";
	const std::string expected = "POST /api/stage HTTP/1.1\r\nHost: 100.64.0.1:8420\r\nAuthorization: Bearer secret\r\n"
		"Accept: application/json\r\nContent-Type: application/json\r\nContent-Length: 19\r\n\r\n" + body;
	HttpRequest http;
	for (const size_t partSize : {size_t(1), size_t(7), SIZE_MAX})
	{
		FakeStream stream;
		stream.partSize = partSize;
		stream.response = respond("{}");
		CHECK(post(http, stream, body) == HttpError::None);
		CHECK(stream.sent == expected);
		CHECK(!http.canRetry());
	}

	// The response is only complete with all its body
	const std::string created = "HTTP/1.1 201 Created\r\nContent-Length: 18\r\n\r\n{\"hash\":\"abc1234\"}";
	for (size_t size = 0; size <= created.size(); size++)
	{
		FakeStream stream;
		stream.response = created.substr(0, size);
		post(http, stream);
		const bool isWhole = size == created.size();
		CHECK(getOutcome(http) == (isWhole ? WriteOutcome::Done : WriteOutcome::Unknown));
		CHECK(isWhole || (http.getError() == HttpError::ConnectionLost && http.getStatus() == 0));
		CHECK(!http.canRetry());
	}

	// The same cut can be retried with a GET, only if nothing arrived
	FakeStream closed;
	CHECK(request(http, closed) == HttpError::ConnectionLost && http.canRetry());
	CHECK(post(http, closed) == HttpError::ConnectionLost && !http.canRetry());

	// Nothing has left before the first write
	FakeStream stream;
	http.start(stream, CONFIG, "/api/stage", "", 0, "{}");
	CHECK(!http.hasSent() && stream.sent.empty());

	// A write that fails may have taken the bytes
	for (const StreamResult::State state : {StreamResult::State::Failed, StreamResult::State::Closed})
	{
		stream.writeResult = StreamResult{state};
		CHECK(post(http, stream) == HttpError::ConnectionLost);
		CHECK(http.hasSent() && !http.hasSentBytes() && !http.canRetry());
		CHECK(getOutcome(http) == WriteOutcome::Unknown);
	}

	// The bytes are written again only if it is sure that they were not taken
	stream = {};
	stream.writeResult = StreamResult{StreamResult::State::Pending};
	stream.isPendingEmpty = false;
	CHECK(post(http, stream) == HttpError::ConnectionLost && http.getErrorDetail() == "send pending");
	const std::string once = stream.sent;
	CHECK(http.update(0) && stream.sent == once && once.ends_with("\r\n\r\n{}"));
	CHECK(getOutcome(http) == WriteOutcome::Unknown);

	stream = {};
	stream.writeResult = StreamResult{StreamResult::State::Pending};
	http.start(stream, CONFIG, "/api/stage", "", 0, "{}");
	CHECK(!http.update(0) && http.hasSent() && !http.hasSentBytes());
	CHECK(http.update(10'000) && http.getError() == HttpError::Timeout && getOutcome(http) == WriteOutcome::Unknown);

	// A write waits more than a read for its response
	stream = {};
	stream.end = {StreamResult::State::Pending};
	http.start(stream, CONFIG, "/api/commit", "", 1000, "{}");
	CHECK(!http.update(1000));
	CHECK(!http.update(31'000));
	CHECK(!http.update(60'999));
	CHECK(http.update(61'000) && http.getError() == HttpError::Timeout && !http.canRetry());

	// reset() forgets the POST
	http.reset();
	CHECK(!http.hasSent());
}

void testWriteOutcome()
{
	for (const bool wasSent : {false, true})
		for (const int status : {0, 201, 409, 500})
			CHECK(getWriteOutcome(false, wasSent, status) == (wasSent ? WriteOutcome::Unknown : WriteOutcome::NotSent));
	// A complete response means that it was sent, but the status is what counts
	for (const bool wasSent : {false, true})
		for (int status = 100; status < 600; status++)
		{
			const WriteOutcome expected = status >= 200 && status < 300 ? WriteOutcome::Done
				: (status >= 400 && status < 500) || status == 503 ? WriteOutcome::Rejected : WriteOutcome::Unknown;
			CHECK(getWriteOutcome(true, wasSent, status) == expected);
		}

	// An interim response is not one
	HttpRequest http;
	FakeStream stream;
	stream.response = "HTTP/1.1 100 Continue\r\n\r\n";
	CHECK(post(http, stream) == HttpError::InvalidResponse && getOutcome(http) == WriteOutcome::Unknown);
	stream = {};
	stream.response = "HTTP/1.1 304 Not Modified\r\n\r\n";
	CHECK(post(http, stream) == HttpError::None && getOutcome(http) == WriteOutcome::Unknown);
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

// The most that the Tailscale stream can take at once. The server allows the same.
void testBiggestCommit()
{
	constexpr size_t MAX_REQUEST_BYTES = 10'240;
	const Computer config = {"PC", 0x647FFFFF, 65535, std::string(128, 'k')};
	const std::vector<std::string> versions(200, std::string(16, 'f'));

	// 500 units of the keyboard: what grows the most in JSON, and in UTF-8
	std::string characters;
	for (int i = 0; i < 500; i++)
		characters += "\u20ac";
	for (const std::string& message : {std::string(500, '\n'), std::string(500, '"'), characters})
	{
		const std::string body = commitBody(std::string(12, 'f'), std::string(32, 'f'), versions, message,
			std::string(32, 'f'));
		FakeStream stream;
		HttpRequest http;
		http.start(stream, config, COMMIT_POST_TARGET, "", 0, body);
		http.update(0);
		CHECK(stream.sent.ends_with(body));
		CHECK(stream.sent.size() < MAX_REQUEST_BYTES);
	}
}

} // namespace

void testHttpRequest()
{
	testBiggestCommit();
	signal(SIGPIPE, SIG_IGN);
	testResponses();
	testBadResponses();
	testReuse();
	testTimeouts();
	testPost();
	testWriteOutcome();
	testSocketStream();
}
