#pragma once

#include "config.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

enum class HttpError
{
	None,
	CannotConnect,
	Timeout,
	ConnectionLost,
	ResponseTooLarge,
	InvalidResponse,
	OutOfMemory,
};

// A GET request that never blocks: update() does what it can and returns.
// It only supports what the server needs: responses with Content-Length, and
// one request per connection. It doesn't follow redirects, so that the key is
// only sent to the server in the config.
class HttpRequest
{
public:
	// The patch is up to 64 KiB, but JSON can use 6 bytes for one ("\u001b").
	// That is 384 KiB, plus the paths.
	static constexpr size_t MAX_BODY_BYTES = 512 * 1024;

	HttpRequest() = default;
	HttpRequest(const HttpRequest&) = delete;
	HttpRequest& operator=(const HttpRequest&) = delete;
	~HttpRequest() { reset(); }

	// now is in milliseconds, from any clock that never goes back
	void start(const Config& config, const std::string& target, uint64_t now);
	// Returns true when it has finished, well or not
	bool update(uint64_t now);
	// Closes the connection and frees the response
	void reset();

	HttpError getError() const { return error; }
	// The step that failed and its errno, as in "connect 111". Empty if it was not the network.
	const std::string& getErrorDetail() const { return errorDetail; }
	int getStatus() const { return status; }
	std::string_view getBody() const { return {buffer + bodyStart, bodySize}; }

private:
	enum class Step
	{
		Idle,
		Connecting,
		Sending,
		Receiving,
		Finished,
	};

	void updateConnecting();
	void updateSending();
	void updateReceiving();
	bool growBuffer();
	void parseHeaders();
	void finish(HttpError result);
	void finishWithErrno(HttpError result, const char* stepName);
	void closeSocket();

	Step step = Step::Idle;
	HttpError error = HttpError::None;
	std::string errorDetail;
	int socketFd = -1;
	uint64_t startTime = 0;

	std::string request;
	size_t sentBytes = 0;

	// Headers and body together, as they arrive
	char* buffer = nullptr;
	size_t capacity = 0;
	size_t receivedBytes = 0;

	int status = 0;
	// 0 until all the headers have arrived
	size_t bodyStart = 0;
	size_t bodySize = 0;
};
