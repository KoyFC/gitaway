#include "http_request.hpp"

#include <algorithm>
#include <cstdlib>
#include <strings.h>

namespace {

// Without a total limit, because on a slow network a big diff needs its time.
constexpr uint64_t SEND_TIMEOUT_MS = 10'000;
// The server allows 10 seconds for each git command, and a diff needs several.
// With less time, its 504 would never arrive.
constexpr uint64_t RESPONSE_TIMEOUT_MS = 30'000;
// A write waits for its turn, and for a signature
constexpr uint64_t WRITE_RESPONSE_TIMEOUT_MS = 60'000;
constexpr uint64_t RECEIVE_TIMEOUT_MS = 15'000;

constexpr size_t INITIAL_CAPACITY = 16 * 1024;
constexpr size_t MAX_HEADER_BYTES = 8 * 1024;
constexpr size_t MAX_CAPACITY = MAX_HEADER_BYTES + HttpRequest::MAX_BODY_BYTES;

constexpr size_t MAX_ETAG_BYTES = 128;

// So that a cancelled request ends soon
constexpr int MAX_READS_PER_UPDATE = 8;

std::string buildRequest(const Computer& computer, const std::string& target, const std::string& etag,
	const std::string& body)
{
	const bool isPost = !body.empty();
	return std::string(isPost ? "POST " : "GET ") + target + " HTTP/1.1\r\n"
		"Host: " + formatAddress(computer.address) + ":" + std::to_string(computer.port) + "\r\n"
		"Authorization: Bearer " + computer.key + "\r\n"
		"Accept: application/json\r\n"
		+ (isPost ? "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n"
			: etag.empty() ? "" : "If-None-Match: " + etag + "\r\n")
		+ "\r\n" + body;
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

// It is sent back in a header. Without spaces, which no server uses in practice.
bool isValidEtag(std::string_view etag)
{
	return !etag.empty() && etag.size() <= MAX_ETAG_BYTES
		&& std::all_of(etag.begin(), etag.end(), [](char c) { return c > ' ' && c <= '~'; });
}

// Returns false if the line is not the header with that name, in lowercase
bool readHeader(std::string_view line, std::string_view name, std::string_view& value)
{
	if (line.size() <= name.size() || line[name.size()] != ':'
		|| strncasecmp(line.data(), name.data(), name.size()) != 0)
		return false;
	value = line.substr(name.size() + 1);
	const size_t start = value.find_first_not_of(" \t");
	value = start == std::string_view::npos ? std::string_view()
		: value.substr(start, value.find_last_not_of(" \t") - start + 1);
	return true;
}

} // namespace

void HttpRequest::start(Stream& newStream, const Computer& computer, const std::string& target,
	const std::string& knownEtag, uint64_t now, const std::string& body)
{
	reset();
	stream = &newStream;
	lastProgressTime = now;
	isPost = !body.empty();
	request = buildRequest(computer, target, knownEtag, body);
	step = Step::Sending;
}

bool HttpRequest::update(uint64_t now)
{
	if (step == Step::Sending)
		updateSending(now);
	if (step == Step::Receiving)
		updateReceiving(now);

	if (step == Step::Sending || step == Step::Receiving)
	{
		const uint64_t limit = step == Step::Sending ? SEND_TIMEOUT_MS
			: receivedBytes > 0 ? RECEIVE_TIMEOUT_MS
			: isPost ? WRITE_RESPONSE_TIMEOUT_MS : RESPONSE_TIMEOUT_MS;
		if (now - lastProgressTime >= limit)
		{
			finish(HttpError::Timeout);
			errorDetail = sentBytes == 0 ? "send" : receivedBytes == 0 ? "wait" : "recv";
		}
	}
	return step == Step::Finished;
}

void HttpRequest::reset()
{
	free(buffer);
	buffer = nullptr;
	capacity = 0;
	receivedBytes = 0;
	stream = nullptr;
	request.clear();
	sentBytes = 0;
	isWriteTried = false;
	isPost = false;
	status = 0;
	etag.clear();
	isStreamReusable = false;
	bodyStart = 0;
	bodySize = 0;
	error = HttpError::None;
	errorDetail.clear();
	step = Step::Idle;
}

void HttpRequest::updateSending(uint64_t now)
{
	while (sentBytes < request.size())
	{
		// Before the call, because it can take bytes and still report an error
		isWriteTried = true;
		const StreamResult result = stream->write(request.data() + sentBytes, request.size() - sentBytes);
		if (result.state == StreamResult::State::Pending)
		{
			// Writing them again could send the POST twice
			if (isPost && !stream->isPendingWriteEmpty())
			{
				finish(HttpError::ConnectionLost);
				errorDetail = "send pending";
			}
			return;
		}
		if (result.state != StreamResult::State::Done)
			return finishWithStream(result, "send");
		sentBytes += result.bytes;
		lastProgressTime = now;
	}
	step = Step::Receiving;
}

void HttpRequest::updateReceiving(uint64_t now)
{
	for (int i = 0; i < MAX_READS_PER_UPDATE; i++)
	{
		if (receivedBytes == capacity && !growBuffer())
			return;

		const StreamResult result = stream->read(buffer + receivedBytes, capacity - receivedBytes);
		if (result.state == StreamResult::State::Pending)
			return;
		if (result.state != StreamResult::State::Done)
			return finishWithStream(result, "recv");
		receivedBytes += result.bytes;
		lastProgressTime = now;

		if (bodyStart == 0)
			parseHeaders();
		if (step == Step::Finished)
			return;
		if (bodyStart > 0 && receivedBytes - bodyStart >= bodySize)
		{
			// Bytes that nobody asked for would be taken as the next response
			isStreamReusable = isStreamReusable && receivedBytes - bodyStart == bodySize;
			return finish(HttpError::None);
		}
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
	isStreamReusable = headers.starts_with("HTTP/1.1");
	while (!headers.empty())
	{
		const size_t lineEnd = headers.find("\r\n");
		const std::string_view line = headers.substr(0, lineEnd);
		headers = lineEnd == std::string_view::npos ? std::string_view() : headers.substr(lineEnd + 2);

		std::string_view value;
		if (readHeader(line, "content-length", value))
		{
			if (!parseLength(value, length))
				return finish(HttpError::InvalidResponse);
			hasLength = true;
		}
		else if (readHeader(line, "connection", value) && strncasecmp(value.data(), "close", value.size()) == 0)
			isStreamReusable = false;
		else if (readHeader(line, "etag", value) && isValidEtag(value))
			etag = value;
	}
	// It never has a body, even if it says the length of the content
	if (code == 304)
	{
		hasLength = true;
		length = 0;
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
	// It has the key, and it is not needed any more
	request.clear();
	stream = nullptr;
	if (result != HttpError::None)
	{
		status = 0;
		etag.clear();
		isStreamReusable = false;
		bodyStart = 0;
		bodySize = 0;
	}
	error = result;
	step = Step::Finished;
}

void HttpRequest::finishWithStream(const StreamResult& result, const char* stepName)
{
	finish(HttpError::ConnectionLost);
	errorDetail = std::string(stepName)
		+ (result.state == StreamResult::State::Closed ? " closed" : " " + std::to_string(result.code));
}
