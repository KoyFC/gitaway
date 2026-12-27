#pragma once

#include "connection.hpp"
#include "http_request.hpp"
#include "lan_connection.hpp"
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
	// What is at that address of the local network is not the computer of the key
	LanRejected,
	// Connected, but see getHttpError()
	Http,
};

enum class RequestPhase
{
	Joining,
	Connecting,
	Requesting,
};

// Empty while requesting
const char* getPhaseMessage(RequestPhase phase);

// Makes the requests in another thread, because joining Tailscale and connecting
// can take seconds. The main thread only calls these functions, and none of them
// waits for the network, except the destructor, which cancels everything first.
class RequestWorker
{
public:
	using Phase = RequestPhase;

	RequestWorker();
	RequestWorker(const RequestWorker&) = delete;
	RequestWorker& operator=(const RequestWorker&) = delete;
	~RequestWorker();

	// Replaces the previous request, even if it has not finished. With a body it is
	// a POST, which uses a new connection and is never sent twice.
	// authKey is to join Tailscale the first time, and can be empty.
	void start(const Connection& connection, const std::string& authKey, const std::string& target,
		const std::string& etag, const std::string& body = "");
	// Discards the request and its response
	void cancel();
	bool isFinished();
	Phase getPhase() const { return phase; }
	// If something of the last POST may have left the console. It can be asked after
	// isFinished() returns true, or after cancel(), until the next start().
	bool wasSent();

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
		Connection connection;
		std::string authKey;
		std::string target;
		std::string etag;
		std::string body;
	};

	void run();
	void runJob(const Job& job);
	void waitWhileIdle();
	RequestError connect(const Connection& connection, const std::string& authKey);
	RequestError connectLan(const Connection& connection);
	// Returns false, without marking it, if it was cancelled
	bool markSending();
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

	// Protects these four
	LightLock lock;
	Job nextJob;
	bool hasNextJob = false;
	bool isDone = false;
	// Not in request, which is reset when it is cancelled
	bool isSent = false;

	// Only for the other thread, or for both when it has finished
	RequestError error = RequestError::None;
	std::string errorDetail;
	uint64_t durationMs = 0;
	HttpRequest request;

	Tailnet tailnet;
	// Unencrypted
	std::unique_ptr<SocketStream> localStream;
	std::unique_ptr<LanConnection> lanConnection;
	// What the open connection is for, and the address that it uses
	Connection connected;
	Endpoint endpoint;
	std::string connectedAuthKey;
	uint64_t lastUseTime = 0;
	int failureCount = 0;
	// Clock of the console minus the time that it has been awake
	int64_t sleepOffset = 0;
};
