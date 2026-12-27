#include "lan_connection.hpp"

void LanConnection::start(const std::vector<Endpoint>& addresses, const std::string& key, uint64_t now)
{
	tls.reset();
	socket.reset();
	endpoints = addresses;
	index = 0;
	step = Step::Next;
	stepStart = now;
	status = Status::Pending;
	error = Error::None;
	errorDetail.clear();
	if (!lan::hashKey(key, keyHash))
	{
		fail(Error::Internal, "crypto");
		index = endpoints.size();
	}
}

LanConnection::Status LanConnection::update(uint64_t now)
{
	if (status != Status::Pending)
		return status;

	if (step == Step::Next)
	{
		if (index >= endpoints.size())
		{
			keyHash = {};
			status = Status::Failed;
			return status;
		}
		socket = std::make_unique<SocketStream>();
		stepStart = now;
		step = Step::Connecting;
		if (!socket->start(endpoints[index].address, endpoints[index].port))
			fail(Error::Refused, "connect " + std::to_string(socket->getError()));
		return status;
	}
	if (step == Step::Connecting)
	{
		const StreamResult result = socket->isConnected();
		if (result.state == StreamResult::State::Done)
		{
			tls = std::make_unique<TlsStream>();
			stepStart = now;
			step = Step::Handshake;
			if (!tls->start(*socket, keyHash))
				fail(Error::Internal, "tls setup");
		}
		else if (result.state != StreamResult::State::Pending)
			fail(Error::Refused, "connect " + std::to_string(result.code));
		else if (now - stepStart >= CONNECT_TIMEOUT_MS)
			fail(Error::Timeout, "connect");
		return status;
	}

	const StreamResult result = tls->handshake();
	if (result.state == StreamResult::State::Done)
	{
		keyHash = {};
		step = Step::Done;
		status = Status::Connected;
	}
	else if (result.state == StreamResult::State::Closed)
		fail(Error::Closed, "tls closed");
	else if (result.state == StreamResult::State::Failed)
	{
		// Without Tailscale, the first bytes are what tell if it is connected
		const bool isTls = result.code < 0;
		fail(isTls ? Error::Rejected : Error::Refused, (isTls ? "tls " : "connect ") + std::to_string(result.code));
	}
	else if (now - stepStart >= HANDSHAKE_TIMEOUT_MS)
		fail(Error::Timeout, "tls");
	return status;
}

// Drops the address that was being tried
void LanConnection::fail(Error reason, std::string detail)
{
	tls.reset();
	socket.reset();
	// What one of them answered says more than the silence of another
	if (reason > error || error == Error::None)
	{
		error = reason;
		errorDetail = std::move(detail);
	}
	index++;
	step = Step::Next;
}
