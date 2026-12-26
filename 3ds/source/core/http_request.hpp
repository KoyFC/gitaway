#pragma once

#include "config.hpp"
#include "stream.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

enum class HttpError
{
	None,
	Timeout,
	ConnectionLost,
	ResponseTooLarge,
	InvalidResponse,
	OutOfMemory,
};

// A GET request that never blocks: update() does what it can and returns.
// It only supports what the server needs: responses with Content-Length. It
// doesn't follow redirects, so that the key is only sent to the server in the config.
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

	// The stream has to live until the request finishes. etag can be empty: if not,
	// the status is 304 when the content is still the same.
	// now is in milliseconds, from any clock that never goes back.
	void start(Stream& stream, const Config& config, const std::string& target, const std::string& etag, uint64_t now);
	// Returns true when it has finished, well or not
	bool update(uint64_t now);
	// Frees the response
	void reset();

	HttpError getError() const { return error; }
	// The step that failed and its code, as in "recv 104". Empty if it was not the network.
	const std::string& getErrorDetail() const { return errorDetail; }
	bool hasSent() const { return sentBytes > 0; }
	bool hasResponse() const { return receivedBytes > 0; }
	int getStatus() const { return status; }
	const std::string& getEtag() const { return etag; }
	std::string_view getBody() const { return {buffer + bodyStart, bodySize}; }
	// If the stream can be used for another request
	bool canReuseStream() const { return isStreamReusable; }

private:
	enum class Step
	{
		Idle,
		Sending,
		Receiving,
		Finished,
	};

	void updateSending(uint64_t now);
	void updateReceiving(uint64_t now);
	bool growBuffer();
	void parseHeaders();
	void finish(HttpError result);
	void finishWithStream(const StreamResult& result, const char* stepName);

	Step step = Step::Idle;
	HttpError error = HttpError::None;
	std::string errorDetail;
	Stream* stream = nullptr;
	// When the last byte was sent or received
	uint64_t lastProgressTime = 0;

	std::string request;
	size_t sentBytes = 0;

	// Headers and body together, as they arrive
	char* buffer = nullptr;
	size_t capacity = 0;
	size_t receivedBytes = 0;

	int status = 0;
	std::string etag;
	bool isStreamReusable = false;
	// 0 until all the headers have arrived
	size_t bodyStart = 0;
	size_t bodySize = 0;
};
