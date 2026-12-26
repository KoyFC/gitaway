#include "http_request.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

constexpr uint64_t CONNECT_TIMEOUT_MS = 5'000;
// The server allows 10 seconds for each git command, and a diff needs several.
// With less time, its 504 would never arrive.
constexpr uint64_t TOTAL_TIMEOUT_MS = 30'000;

constexpr size_t INITIAL_CAPACITY = 16 * 1024;
constexpr size_t MAX_HEADER_BYTES = 8 * 1024;
constexpr size_t MAX_CAPACITY = MAX_HEADER_BYTES + HttpRequest::MAX_BODY_BYTES;

// Reading everything at once could take longer than a frame
constexpr int MAX_READS_PER_UPDATE = 8;
// The 3DS handles reads of 8 KiB or more in another way, so stay below
constexpr size_t MAX_READ_BYTES = 4 * 1024;

bool wouldBlock(int code)
{
	return code == EAGAIN || code == EWOULDBLOCK || code == EINTR;
}

std::string buildRequest(const Config& config, const std::string& target)
{
	std::string host;
	for (int shift = 24; shift >= 0; shift -= 8)
	{
		host += std::to_string((config.address >> shift) & 0xFF);
		host += shift > 0 ? '.' : ':';
	}
	host += std::to_string(config.port);

	return "GET " + target + " HTTP/1.1\r\n"
		"Host: " + host + "\r\n"
		"Authorization: Bearer " + config.key + "\r\n"
		"Accept: application/json\r\n"
		"Connection: close\r\n"
		"\r\n";
}

// Reads the digits at the start of text. Returns false if there are none or too many.
bool parseLength(std::string_view text, size_t& out)
{
	size_t digits = 0;
	out = 0;
	while (digits < text.size() && text[digits] >= '0' && text[digits] <= '9')
	{
		if (digits == 9)
			return false;
		out = out * 10 + static_cast<size_t>(text[digits] - '0');
		digits++;
	}
	return digits > 0 && text.find_first_not_of(" \t", digits) == std::string_view::npos;
}

} // namespace

void HttpRequest::start(const Config& config, const std::string& target, uint64_t now)
{
	reset();
	startTime = now;
	request = buildRequest(config, target);

	socketFd = socket(AF_INET, SOCK_STREAM, 0);
	if (socketFd < 0)
		return finishWithErrno(HttpError::CannotConnect, "socket");
	if (fcntl(socketFd, F_SETFL, O_NONBLOCK) < 0)
		return finishWithErrno(HttpError::CannotConnect, "fcntl");

	sockaddr_in address = {};
	address.sin_family = AF_INET;
	address.sin_port = htons(config.port);
	address.sin_addr.s_addr = htonl(config.address);
	step = Step::Connecting;
	if (connect(socketFd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0)
		step = Step::Sending;
	else if (errno != EINPROGRESS)
		finishWithErrno(HttpError::CannotConnect, "connect");
}

bool HttpRequest::update(uint64_t now)
{
	if (step == Step::Connecting)
		updateConnecting();
	if (step == Step::Sending)
		updateSending();
	if (step == Step::Receiving)
		updateReceiving();

	if (step != Step::Idle && step != Step::Finished)
	{
		const uint64_t limit = step == Step::Connecting ? CONNECT_TIMEOUT_MS : TOTAL_TIMEOUT_MS;
		if (now - startTime >= limit)
			finish(HttpError::Timeout);
	}
	return step == Step::Finished;
}

void HttpRequest::reset()
{
	closeSocket();
	free(buffer);
	buffer = nullptr;
	capacity = 0;
	receivedBytes = 0;
	request.clear();
	sentBytes = 0;
	status = 0;
	bodyStart = 0;
	bodySize = 0;
	error = HttpError::None;
	errorDetail.clear();
	step = Step::Idle;
}

void HttpRequest::updateConnecting()
{
	pollfd item = {};
	item.fd = socketFd;
	item.events = POLLOUT;
	const int result = poll(&item, 1, 0);
	if (result < 0 && !wouldBlock(errno))
		return finishWithErrno(HttpError::CannotConnect, "poll");
	// The first send tells if it is really connected. SO_ERROR is not reliable on the
	// 3DS, where the value is not translated to the usual error numbers.
	if (result > 0 && item.revents != 0)
		step = Step::Sending;
}

void HttpRequest::updateSending()
{
	while (sentBytes < request.size())
	{
		const size_t size = std::min(request.size() - sentBytes, MAX_READ_BYTES);
		const ssize_t sent = send(socketFd, request.data() + sentBytes, size, 0);
		if (sent < 0 && wouldBlock(errno))
			return;
		if (sent < 0 && sentBytes == 0 && errno == ENOTCONN)
		{
			step = Step::Connecting;
			return;
		}
		if (sent <= 0)
			return finishWithErrno(sentBytes == 0 ? HttpError::CannotConnect : HttpError::ConnectionLost, "send");
		sentBytes += static_cast<size_t>(sent);
	}
	step = Step::Receiving;
}

void HttpRequest::updateReceiving()
{
	for (int i = 0; i < MAX_READS_PER_UPDATE; i++)
	{
		if (receivedBytes == capacity && !growBuffer())
			return;

		const size_t size = std::min(capacity - receivedBytes, MAX_READ_BYTES);
		const ssize_t received = recv(socketFd, buffer + receivedBytes, size, 0);
		if (received < 0 && wouldBlock(errno))
			return;
		if (received < 0)
			return finishWithErrno(HttpError::ConnectionLost, "recv");
		if (received == 0)
			return finish(HttpError::ConnectionLost);
		receivedBytes += static_cast<size_t>(received);

		if (bodyStart == 0)
			parseHeaders();
		if (step == Step::Finished)
			return;
		if (bodyStart > 0 && receivedBytes - bodyStart >= bodySize)
			return finish(HttpError::None);
	}
}

// Returns false, with the request finished, if it can't grow any more
bool HttpRequest::growBuffer()
{
	if (capacity == MAX_CAPACITY)
	{
		finish(HttpError::ResponseTooLarge);
		return false;
	}

	const size_t newCapacity = capacity == 0 ? INITIAL_CAPACITY : std::min(capacity * 2, MAX_CAPACITY);
	char* newBuffer = static_cast<char*>(realloc(buffer, newCapacity));
	if (!newBuffer)
	{
		finish(HttpError::OutOfMemory);
		return false;
	}
	buffer = newBuffer;
	capacity = newCapacity;
	return true;
}

// Does nothing if they have not arrived completely
void HttpRequest::parseHeaders()
{
	const std::string_view received(buffer, receivedBytes);
	const size_t headersEnd = received.find("\r\n\r\n");
	if (headersEnd == std::string_view::npos || headersEnd > MAX_HEADER_BYTES)
	{
		if (receivedBytes > MAX_HEADER_BYTES)
			finish(HttpError::InvalidResponse);
		return;
	}

	// "HTTP/1.1 200 OK"
	std::string_view headers = received.substr(0, headersEnd);
	size_t code = 0;
	if (!headers.starts_with("HTTP/1.") || headers.size() < 12 || headers[8] != ' '
		|| !parseLength(headers.substr(9, 3), code) || code < 200)
		return finish(HttpError::InvalidResponse);

	bool hasLength = false;
	size_t length = 0;
	while (!headers.empty())
	{
		const size_t lineEnd = headers.find("\r\n");
		const std::string_view line = headers.substr(0, lineEnd);
		headers = lineEnd == std::string_view::npos ? std::string_view() : headers.substr(lineEnd + 2);

		constexpr std::string_view NAME = "content-length:";
		if (line.size() <= NAME.size() || strncasecmp(line.data(), NAME.data(), NAME.size()) != 0)
			continue;
		const size_t valueStart = line.find_first_not_of(" \t", NAME.size());
		if (valueStart == std::string_view::npos || !parseLength(line.substr(valueStart), length))
			return finish(HttpError::InvalidResponse);
		hasLength = true;
	}
	if (!hasLength)
		return finish(HttpError::InvalidResponse);
	if (length > MAX_BODY_BYTES)
		return finish(HttpError::ResponseTooLarge);

	status = static_cast<int>(code);
	bodyStart = headersEnd + 4;
	bodySize = length;
}

void HttpRequest::finish(HttpError result)
{
	closeSocket();
	// It has the key, and it is not needed any more
	request.clear();
	if (result != HttpError::None)
	{
		status = 0;
		bodyStart = 0;
		bodySize = 0;
	}
	error = result;
	step = Step::Finished;
}

void HttpRequest::finishWithErrno(HttpError result, const char* stepName)
{
	// Before closing the socket, which could change errno
	errorDetail = std::string(stepName) + " " + std::to_string(errno);
	finish(result);
}

void HttpRequest::closeSocket()
{
	if (socketFd >= 0)
		close(socketFd);
	socketFd = -1;
}
