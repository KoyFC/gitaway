#include "request_worker.hpp"

#include "network.hpp"
#include "pairing.hpp"

#include <mbedtls/platform_util.h>
#include <psa/crypto.h>

namespace {

constexpr size_t STACK_BYTES = 64 * 1024;
constexpr s64 WAIT_NS = 1'000'000;
constexpr s64 IDLE_WAIT_NS = 5'000'000;

constexpr uint64_t LOCAL_CONNECT_TIMEOUT_MS = 5'000;
// The server closes it after 75 seconds
constexpr uint64_t MAX_IDLE_MS = 65'000;
constexpr int64_t MIN_SLEEP_MS = 3'000;
// After these errors in a row, leave Tailscale and start again from scratch
constexpr int MAX_FAILURES = 2;
// As long as "npm run pair" waits
constexpr uint64_t PAIRING_SEARCH_MS = 180'000;

uint64_t getTimeMs()
{
	// Unlike the clock of the console, it can't be changed. It stops while it sleeps.
	return svcGetSystemTick() / static_cast<uint64_t>(CPU_TICKS_PER_MSEC);
}

RequestError toRequestError(Tailnet::Error error)
{
	switch (error)
	{
	case Tailnet::Error::None:
		return RequestError::None;
	case Tailnet::Error::Unreachable:
		return RequestError::TailscaleUnreachable;
	case Tailnet::Error::NotJoined:
		return RequestError::TailscaleNotJoined;
	case Tailnet::Error::PcNotFound:
		return RequestError::PcNotFound;
	case Tailnet::Error::PcTimeout:
		return RequestError::PcTimeout;
	case Tailnet::Error::PcRefused:
		return RequestError::PcRefused;
	case Tailnet::Error::Internal:
		break;
	}
	return RequestError::Console;
}

PairingStatus::Failure toPairingFailure(PairingSession::Error error)
{
	switch (error)
	{
	case PairingSession::Error::Refused:
		return PairingStatus::Failure::Refused;
	case PairingSession::Error::Timeout:
		return PairingStatus::Failure::Timeout;
	case PairingSession::Error::Closed:
		return PairingStatus::Failure::Closed;
	case PairingSession::Error::Invalid:
		return PairingStatus::Failure::Invalid;
	case PairingSession::Error::None:
	case PairingSession::Error::Internal:
		break;
	}
	return PairingStatus::Failure::Internal;
}

} // namespace

const char* getPhaseMessage(RequestPhase phase)
{
	switch (phase)
	{
	case RequestPhase::Joining:
		return "Joining your Tailscale network...";
	case RequestPhase::Connecting:
		return "Connecting to the PC...";
	default:
		return "";
	}
}

RequestWorker::RequestWorker()
{
	LightLock_Init(&lock);
	s32 priority = 0x30;
	svcGetThreadPriority(&priority, CUR_THREAD_HANDLE);
	// Below the main thread, so that the screen never waits
	thread = threadCreate([](void* worker) { static_cast<RequestWorker*>(worker)->run(); }, this, STACK_BYTES,
		priority + 1, -2, false);
}

RequestWorker::~RequestWorker()
{
	if (!thread)
		return;
	isExiting = true;
	isCancelled = true;
	Tailnet::cancelAll();
	threadJoin(thread, U64_MAX);
	threadFree(thread);
}

void RequestWorker::start(const Connection& connection, const std::string& authKey, const std::string& target,
	const std::string& etag, const std::string& body)
{
	replaceJob({connection, authKey, target, etag, body, {}});
}

void RequestWorker::search(const std::vector<std::string>& keys)
{
	replaceJob({{}, "", "", "", "", keys, Job::Kind::Search});
}

void RequestWorker::startPairing()
{
	replaceJob({{}, "", "", "", "", {}, Job::Kind::Pairing});
}

PairingStatus RequestWorker::getPairing()
{
	LightLock_Lock(&lock);
	PairingStatus result = pairingStatus;
	LightLock_Unlock(&lock);
	return result;
}

std::string RequestWorker::getPairingKey()
{
	LightLock_Lock(&lock);
	std::string result = pairingKey;
	LightLock_Unlock(&lock);
	return result;
}

void RequestWorker::tryNextPc()
{
	LightLock_Lock(&lock);
	isNextPcWanted = true;
	LightLock_Unlock(&lock);
}

void RequestWorker::finishPairing()
{
	LightLock_Lock(&lock);
	isFinishWanted = true;
	LightLock_Unlock(&lock);
}

void RequestWorker::forgetPairing()
{
	mbedtls_platform_zeroize(pairingKey.data(), pairingKey.size());
	pairingKey.clear();
	mbedtls_platform_zeroize(pairingStatus.pin.data(), pairingStatus.pin.size());
	pairingStatus = {};
	isNextPcWanted = false;
	isFinishWanted = false;
}

SearchState RequestWorker::getSearch()
{
	LightLock_Lock(&lock);
	SearchState result = searchState;
	LightLock_Unlock(&lock);
	return result;
}

void RequestWorker::replaceJob(Job job)
{
	LightLock_Lock(&lock);
	const bool isSearch = job.kind == Job::Kind::Search;
	const bool isPairing = job.kind == Job::Kind::Pairing;
	forgetPairing();
	if (isSearch)
	{
		searchState = {};
		searchState.found.resize(job.searchKeys.size());
	}
	nextJob = std::move(job);
	isSent = false;
	hasNextJob = thread != nullptr;
	isCancelled = true;
	isDone = false;
	if (!thread)
	{
		error = RequestError::Console;
		errorDetail = "thread";
		isDone = true;
		searchState.error = RequestError::Console;
		searchState.isFinished = isSearch;
		if (isPairing)
		{
			pairingStatus.stage = PairingStatus::Stage::Failed;
			pairingStatus.failure = PairingStatus::Failure::Console;
		}
	}
	LightLock_Unlock(&lock);
}

void RequestWorker::cancel()
{
	LightLock_Lock(&lock);
	nextJob = {};
	hasNextJob = false;
	forgetPairing();
	isCancelled = true;
	isDone = false;
	LightLock_Unlock(&lock);
}

bool RequestWorker::isFinished()
{
	LightLock_Lock(&lock);
	const bool result = isDone;
	LightLock_Unlock(&lock);
	return result;
}

bool RequestWorker::wasSent()
{
	LightLock_Lock(&lock);
	const bool result = isSent;
	LightLock_Unlock(&lock);
	return result;
}

// Checked and marked at once, so that nothing is sent after cancel() said it was not
bool RequestWorker::markSending()
{
	LightLock_Lock(&lock);
	const bool canSend = !isCancelled;
	if (canSend)
		isSent = true;
	LightLock_Unlock(&lock);
	return canSend;
}

void RequestWorker::run()
{
	checkSleep();
	while (!isExiting)
	{
		Job job;
		LightLock_Lock(&lock);
		const bool hasJob = hasNextJob;
		if (hasJob)
		{
			job = std::move(nextJob);
			nextJob = {};
			hasNextJob = false;
			isCancelled = isExiting.load();
		}
		LightLock_Unlock(&lock);

		if (!hasJob)
		{
			waitWhileIdle();
			continue;
		}

		if (job.kind == Job::Kind::Search)
		{
			runSearch(job.searchKeys);
			continue;
		}
		if (job.kind == Job::Kind::Pairing)
		{
			runPairing();
			continue;
		}
		runJob(job);
		LightLock_Lock(&lock);
		// If not, nobody is waiting for it any more
		if (!isCancelled)
			isDone = true;
		LightLock_Unlock(&lock);
	}
	request.reset();
	disconnectAll();
}

void RequestWorker::runSearch(const std::vector<std::string>& keys)
{
	// Tailscale uses Mbed TLS in its thread, and it has no locks, so it is left first
	disconnectAll();
	failureCount = 0;
	std::vector<std::vector<Endpoint>> found(keys.size());
	if (!network::isWifiConnected())
		return publishSearch(found, RequestError::NoWifi, true);
	if (!network::startSockets() || psa_crypto_init() != PSA_SUCCESS)
		return publishSearch(found, RequestError::Console, true);

	std::vector<Endpoint> destinations;
	for (const uint32_t address : network::getBroadcastAddresses())
		destinations.push_back({address, Discovery::PORT});

	Discovery discovery;
	const bool isStarted = discovery.start(keys, destinations, getTimeMs());
	bool isSearching = isStarted;
	while (isSearching && !isCancelled)
	{
		svcSleepThread(IDLE_WAIT_NS);
		isSearching = discovery.update(getTimeMs());
		publishSearch(discovery.getFound(), RequestError::None, false);
	}
	if (isCancelled)
		return;
	const bool hasFailed = !isStarted || discovery.hasSendFailed();
	found = discovery.getFound();
	found.resize(keys.size());
	// The sockets may be left from before the Wi-Fi changed
	if (hasFailed)
	{
		discovery.reset();
		network::stopSockets();
	}
	publishSearch(found, hasFailed ? RequestError::Console : RequestError::None, true);
}

// Unless it has been replaced
void RequestWorker::publishSearch(const std::vector<std::vector<Endpoint>>& found, RequestError result,
	bool isFinished)
{
	LightLock_Lock(&lock);
	if (!isCancelled)
		searchState = {found, isFinished, result};
	LightLock_Unlock(&lock);
}

// The search and the session use PSA, so they only live here
void RequestWorker::runPairing()
{
	// As in a search
	disconnectAll();
	failureCount = 0;
	PairingStatus status;
	if (!network::isWifiConnected())
		return failPairing(status, PairingStatus::Failure::NoWifi);
	if (!network::startSockets() || psa_crypto_init() != PSA_SUCCESS)
		return failPairing(status, PairingStatus::Failure::Console);

	std::vector<Endpoint> destinations;
	for (const uint32_t address : network::getBroadcastAddresses())
		destinations.push_back({address, PairingSearch::PORT});

	PairingSearch search;
	PairingSession session;
	std::vector<PairingPc> pcs;
	size_t next = 0;
	bool isSearching = false;
	bool hasSession = false;
	bool wasPinShown = false;
	// Why the last PC that was found could not be used
	PairingStatus::Failure lastFailure = PairingStatus::Failure::NotFound;
	const uint64_t startTime = getTimeMs();
	const auto failSearch = [this, &search, &status] {
		const bool isConnected = network::isWifiConnected();
		// The sockets may be left from before the Wi-Fi changed
		search.reset();
		network::stopSockets();
		failPairing(status, isConnected ? PairingStatus::Failure::Console : PairingStatus::Failure::NoWifi);
	};

	while (!isCancelled)
	{
		svcSleepThread(IDLE_WAIT_NS);
		const uint64_t now = getTimeMs();
		if (!hasSession)
		{
			if (isSearching)
			{
				isSearching = search.update(now);
				if (isSearching)
					continue;
				pcs = search.getFound();
				next = 0;
				if (search.hasSendFailed())
					return failSearch();
			}
			else if (next < pcs.size())
			{
				session.start(pcs[next].endpoint, now);
				status.name = pcs[next].name;
				status.pcCount = pcs.size();
				publishPairing(status);
				hasSession = true;
				wasPinShown = false;
				next++;
			}
			else if (now - startTime >= PAIRING_SEARCH_MS)
				return failPairing(status, lastFailure);
			else if (!network::isWifiConnected())
				return failPairing(status, PairingStatus::Failure::NoWifi);
			else if (!search.start(destinations, now))
				return failSearch();
			else
				isSearching = true;
			continue;
		}

		const PairingSession::State before = session.getState();
		const PairingSession::State state = session.update(now);
		if (state == PairingSession::State::Failed)
		{
			if (!network::isWifiConnected())
				return failPairing(status, PairingStatus::Failure::NoWifi);
			const PairingSession::Error reason = session.getError();
			// An answer to the search can be of a PC that is not waiting any more
			const bool isStale = !wasPinShown && (reason == PairingSession::Error::Refused
				|| reason == PairingSession::Error::Closed
				|| (reason == PairingSession::Error::Timeout && before == PairingSession::State::Connecting));
			if (!isStale)
				return failPairing(status, toPairingFailure(reason));
			lastFailure = toPairingFailure(reason);
			hasSession = false;
			status = {};
			publishPairing(status);
			continue;
		}

		const PairingStatus::Stage shown = status.stage;
		switch (state)
		{
		case PairingSession::State::ShowingPin:
			wasPinShown = true;
			status.stage = PairingStatus::Stage::ShowingPin;
			status.pin = session.getPin();
			if (takeCommand(isNextPcWanted) && pcs.size() > 1)
			{
				session.reset();
				hasSession = false;
				next %= pcs.size();
				status.stage = PairingStatus::Stage::Searching;
				status.pin.clear();
			}
			break;
		case PairingSession::State::Accepted:
			status.stage = PairingStatus::Stage::Accepted;
			status.name = session.getName();
			status.pin.clear();
			if (shown != status.stage)
				publishPairing(status, session.getKey());
			if (takeCommand(isFinishWanted))
			{
				session.finish();
				status.stage = PairingStatus::Stage::Finishing;
				publishPairing(status);
			}
			continue;
		case PairingSession::State::Done:
			status.stage = PairingStatus::Stage::Done;
			break;
		default:
			break;
		}
		if (shown != status.stage)
			publishPairing(status);
		// Until the PC closes, so that what was sent is not lost
		if (state == PairingSession::State::Done && !session.isOpen())
			return;
	}
}

// Unless it has been replaced
void RequestWorker::publishPairing(const PairingStatus& status, const std::string& key)
{
	LightLock_Lock(&lock);
	if (!isCancelled)
	{
		pairingStatus = status;
		if (status.stage == PairingStatus::Stage::Accepted)
			pairingKey = key;
		// Saved by then, or of no use
		else
		{
			mbedtls_platform_zeroize(pairingKey.data(), pairingKey.size());
			pairingKey.clear();
		}
	}
	LightLock_Unlock(&lock);
}

void RequestWorker::failPairing(PairingStatus status, PairingStatus::Failure failure)
{
	status.stage = PairingStatus::Stage::Failed;
	status.failure = failure;
	status.pin.clear();
	publishPairing(status);
}

bool RequestWorker::takeCommand(bool& command)
{
	LightLock_Lock(&lock);
	const bool result = command && !isCancelled;
	if (result)
		command = false;
	LightLock_Unlock(&lock);
	return result;
}

void RequestWorker::waitWhileIdle()
{
	tailnet.poll();
	if (checkSleep() || getTimeMs() - lastUseTime > MAX_IDLE_MS)
		disconnect();
	svcSleepThread(IDLE_WAIT_NS);
}

void RequestWorker::runJob(const Job& job)
{
	const uint64_t startTime = getTimeMs();
	request.reset();
	errorDetail.clear();
	if (checkSleep())
		disconnect();
	// A connection, or a network, is only for the route that it was opened for
	if (job.connection.route != connected.route || job.connection.endpoints != connected.endpoints
		|| job.authKey != connectedAuthKey)
	{
		disconnectAll();
		failureCount = 0;
	}
	// Two computers can be on the same server, with their own keys
	else if (job.connection.key != connected.key)
		disconnect();
	connected = job.connection;
	connectedAuthKey = job.authKey;
	// A write never uses a connection that may be closed
	if (!job.body.empty())
		disconnect();

	bool wasReused;
	do
	{
		wasReused = getStream() != nullptr;
		error = wasReused ? RequestError::None : connect(job.connection, job.authKey);
		if (error == RequestError::None && !isCancelled && !getStream())
		{
			error = RequestError::PcRefused;
			errorDetail = "connect closed";
		}
		if (error != RequestError::None || isCancelled)
			break;
		if (!exchange(job))
			break;
		// The server, or the network, can close a connection just before it is used again
	} while (wasReused && request.canRetry());

	lastUseTime = getTimeMs();
	durationMs = lastUseTime - startTime;
	if (isCancelled)
		return;

	if (error == RequestError::None && request.getError() == HttpError::Timeout && wasReused && !request.hasResponse())
	{
		// The connection was open from before, so it does not mean that the PC is still there
		error = RequestError::PcTimeout;
		errorDetail = request.getErrorDetail();
	}
	else if (error == RequestError::None && request.getError() != HttpError::None)
	{
		// Without TLS, the first write is what tells if it is connected
		error = job.connection.route != Route::Lan && request.getError() == HttpError::ConnectionLost
				&& !request.hasSentBytes() ? RequestError::PcRefused
			: RequestError::Http;
		errorDetail = request.getErrorDetail();
	}
	if (error == RequestError::None)
	{
		failureCount = 0;
		return;
	}
	if (!network::isWifiConnected())
		error = RequestError::NoWifi;
	disconnect();
	if (++failureCount >= MAX_FAILURES || error == RequestError::NoWifi)
	{
		disconnectAll();
		failureCount = 0;
	}
}

// Only with Tailscale left, as its thread uses Mbed TLS too, which has no locks
RequestError RequestWorker::connectLan(const Connection& connection)
{
	tailnet.leave();
	if (psa_crypto_init() != PSA_SUCCESS)
	{
		errorDetail = "crypto";
		return RequestError::Console;
	}
	phase = Phase::Connecting;
	lanConnection = std::make_unique<LanConnection>();
	lanConnection->start(connection.endpoints, connection.key, getTimeMs());
	LanConnection::Status status = lanConnection->update(getTimeMs());
	while (status == LanConnection::Status::Pending && !isCancelled)
	{
		svcSleepThread(WAIT_NS);
		status = lanConnection->update(getTimeMs());
	}
	if (status == LanConnection::Status::Connected)
	{
		endpoint = lanConnection->getEndpoint();
		return RequestError::None;
	}
	const LanConnection::Error result = lanConnection->getError();
	errorDetail = lanConnection->getErrorDetail();
	lanConnection.reset();
	switch (result)
	{
	case LanConnection::Error::Timeout:
		return RequestError::PcTimeout;
	// One that does not have the key answers with an alert. Only closing is what a server
	// does with too many connections, or while it stops.
	case LanConnection::Error::Rejected:
		return RequestError::LanRejected;
	case LanConnection::Error::Internal:
		return RequestError::Console;
	default:
		return RequestError::PcRefused;
	}
}

RequestError RequestWorker::connect(const Connection& connection, const std::string& authKey)
{
	disconnect();
	if (!network::isWifiConnected())
		return RequestError::NoWifi;
	if (!network::startSockets())
	{
		errorDetail = "sockets";
		return RequestError::Console;
	}

	// Never one of the other ways if this one fails
	if (connection.route == Route::Lan)
		return connectLan(connection);
	endpoint = connection.endpoints.front();
	const Computer computer = {"", endpoint.address, endpoint.port, connection.key};
	if (connection.route == Route::Tailscale)
	{
		Tailnet::Error result = Tailnet::Error::None;
		if (!tailnet.isJoined())
		{
			phase = Phase::Joining;
			result = tailnet.join(computer, authKey);
		}
		if (result == Tailnet::Error::None && !isCancelled)
		{
			phase = Phase::Connecting;
			result = tailnet.connect(computer);
		}
		errorDetail = result == Tailnet::Error::None ? "" : tailnet.getErrorDetail();
		return toRequestError(result);
	}

	phase = Phase::Connecting;
	localStream = std::make_unique<SocketStream>();
	StreamResult result = {StreamResult::State::Failed, 0, 0};
	if (localStream->start(computer.address, computer.port))
	{
		const uint64_t startTime = getTimeMs();
		result = localStream->isConnected();
		while (result.state == StreamResult::State::Pending && !isCancelled
			&& getTimeMs() - startTime < LOCAL_CONNECT_TIMEOUT_MS)
		{
			svcSleepThread(WAIT_NS);
			result = localStream->isConnected();
		}
	}
	else
	{
		result.code = localStream->getError();
	}
	if (result.state == StreamResult::State::Done)
		return RequestError::None;
	localStream.reset();
	errorDetail = result.state == StreamResult::State::Pending ? "connect" : "connect " + std::to_string(result.code);
	return result.state == StreamResult::State::Pending ? RequestError::PcTimeout : RequestError::PcRefused;
}

bool RequestWorker::exchange(const Job& job)
{
	phase = Phase::Requesting;
	// Only update() writes, after this
	if (!job.body.empty() && !markSending())
		return false;
	// The key is only in the request, which does not exist until the server is connected
	request.start(*getStream(), {"", endpoint.address, endpoint.port, job.connection.key}, job.target, job.etag,
		getTimeMs(), job.body);
	while (!request.update(getTimeMs()))
	{
		if (isCancelled)
		{
			// The rest of the response would be taken as the next one
			request.reset();
			disconnect();
			return false;
		}
		tailnet.poll();
		svcSleepThread(WAIT_NS);
	}
	if (!request.canReuseStream())
		disconnect();
	return true;
}

// Returns true if the console was sleeping since the last call. The connections
// are lost then, but nobody tells it.
bool RequestWorker::checkSleep()
{
	const int64_t offset = static_cast<int64_t>(osGetTime()) - static_cast<int64_t>(getTimeMs());
	const bool hasSlept = offset - sleepOffset > MIN_SLEEP_MS;
	sleepOffset = offset;
	return hasSlept;
}

Stream* RequestWorker::getStream()
{
	if (lanConnection)
		return lanConnection->getStream();
	return localStream ? localStream.get() : tailnet.getStream();
}

void RequestWorker::disconnect()
{
	localStream.reset();
	lanConnection.reset();
	tailnet.disconnect();
}

void RequestWorker::disconnectAll()
{
	disconnect();
	tailnet.leave();
	network::stopSockets();
}
