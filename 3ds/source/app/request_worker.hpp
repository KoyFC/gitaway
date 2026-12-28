#pragma once

#include "connection.hpp"
#include "discovery.hpp"
#include "http_request.hpp"
#include "lan_connection.hpp"
#include "pair_flow.hpp"
#include "socket_stream.hpp"
#include "tailnet.hpp"

#include <3ds.h>

#include <atomic>
#include <memory>
#include <string>
#include <vector>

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

// What a search of the local network has found so far
struct SearchState
{
	// Where the computer of each key is, in the order of the keys
	std::vector<std::vector<Endpoint>> found;
	bool isFinished = false;
	// NoWifi or Console, if it could not search
	RequestError error = RequestError::None;
};

// Makes the requests and the searches in another thread, because joining Tailscale and
// connecting can take seconds. The main thread only calls these functions, and none of them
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
	// Looks for the computers of the keys in the local network, after leaving Tailscale.
	// It replaces the previous request, as start() does.
	void search(const std::vector<std::string>& keys);
	// Of the last search(), until the next one
	SearchState getSearch();
	// Looks for a PC that is waiting to pair, and pairs with it, after leaving Tailscale.
	// It replaces the previous request, as start() does.
	void startPairing();
	// Of the last startPairing()
	PairingStatus getPairing();
	// Empty unless it has been accepted, and until it ends or is cancelled. Wipe the copy.
	std::string getPairingKey();
	// While the PIN is shown
	void tryNextPc();
	// Once the key is saved
	void finishPairing();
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
		enum class Kind
		{
			Request,
			Search,
			Pairing,
		};

		Connection connection;
		std::string authKey;
		std::string target;
		std::string etag;
		std::string body;
		// Only of a search
		std::vector<std::string> searchKeys;
		// A search and a pairing don't use the fields of a request
		Kind kind = Kind::Request;
	};

	void replaceJob(Job job);
	void run();
	void runSearch(const std::vector<std::string>& keys);
	void publishSearch(const std::vector<std::vector<Endpoint>>& found, RequestError result, bool isFinished);
	void runPairing();
	// The key is only given with Accepted
	void publishPairing(const PairingStatus& status, const std::string& key = "");
	void failPairing(PairingStatus status, PairingStatus::Failure failure);
	// Returns if it was asked for, and forgets it
	bool takeCommand(bool& command);
	// With the lock taken
	void forgetPairing();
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

	// Protects these nine
	LightLock lock;
	Job nextJob;
	bool hasNextJob = false;
	bool isDone = false;
	// Not in request, which is reset when it is cancelled
	bool isSent = false;
	SearchState searchState;
	PairingStatus pairingStatus;
	std::string pairingKey;
	// Pressed on the main thread, for the pairing that goes on
	bool isNextPcWanted = false;
	bool isFinishWanted = false;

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
