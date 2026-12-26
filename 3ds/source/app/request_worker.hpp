#pragma once

#include "config.hpp"
#include "http_request.hpp"
#include "socket_stream.hpp"
#include "tailnet.hpp"

#include <3ds.h>

#include <atomic>
#include <memory>
#include <string>

enum class RequestError
{
	None,
	NoWifi,
	// The console could not start its network services, or the thread
	Console,
	TailscaleUnreachable,
	TailscaleNotJoined,
	PcNotFound,
	PcTimeout,
	PcRefused,
	// Connected, but see getHttpError()
	Http,
};

// Makes the requests in another thread, because joining Tailscale and connecting
// can take seconds. The main thread only calls these functions, and none of them
// waits for the network, except the destructor, which cancels everything first.
class RequestWorker
{
public:
	enum class Phase
	{
		Joining,
		Connecting,
		Requesting,
	};

	RequestWorker();
	RequestWorker(const RequestWorker&) = delete;
	RequestWorker& operator=(const RequestWorker&) = delete;
	~RequestWorker();

	// Replaces the previous request, even if it has not finished
	void start(const Config& config, const std::string& target, const std::string& etag);
	// Discards the request and its response
	void cancel();
	bool isFinished();
	Phase getPhase() const { return phase; }

	// Only after isFinished() returns true, and until the next start() or cancel()
	RequestError getError() const { return error; }
	HttpError getHttpError() const { return request.getError(); }
	const std::string& getErrorDetail() const { return errorDetail; }
	int getStatus() const { return request.getStatus(); }
	const std::string& getEtag() const { return request.getEtag(); }
	std::string_view getBody() const { return request.getBody(); }
	uint64_t getDurationMs() const { return durationMs; }

private:
	struct Job
	{
		Config config;
		std::string target;
		std::string etag;
	};

	void run();
	void runJob(const Job& job);
	void waitWhileIdle();
	RequestError connect(const Config& config);
	// Returns false if it was cancelled
	bool exchange(const Job& job);
	bool checkSleep();
	Stream* getStream();
	void disconnect();
	void disconnectAll();

	Thread thread = nullptr;
	std::atomic<bool> isExiting = false;
	std::atomic<bool> isCancelled = false;
	std::atomic<Phase> phase = Phase::Requesting;

	// Protects these three
	LightLock lock;
	Job nextJob;
	bool hasNextJob = false;
	bool isDone = false;

	// Only for the other thread, or for both when it has finished
	RequestError error = RequestError::None;
	std::string errorDetail;
	uint64_t durationMs = 0;
	HttpRequest request;

	Tailnet tailnet;
	std::unique_ptr<SocketStream> localStream;
	Config connectedConfig;
	uint64_t lastUseTime = 0;
	int failureCount = 0;
	// Clock of the console minus the time that it has been awake
	int64_t sleepOffset = 0;
};
