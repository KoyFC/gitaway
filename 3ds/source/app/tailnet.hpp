#pragma once

#include "config.hpp"
#include "stream.hpp"

#include <cstdint>
#include <string>

struct ts3ds;
struct ts3ds_conn;

// The Tailscale network. Its connections are encrypted up to the PC, and only the
// PC that Tailscale knows by that address can open them.
class Tailnet
{
public:
	enum class Error
	{
		None,
		// Tailscale can't be reached
		Unreachable,
		// The console was never added to the network, or it was removed
		NotJoined,
		// The PC is not in the network, or its rules hide it from the console
		PcNotFound,
		PcTimeout,
		// The PC is on, but nothing listens on that port
		PcRefused,
		Internal,
	};

	Tailnet() = default;
	Tailnet(const Tailnet&) = delete;
	Tailnet& operator=(const Tailnet&) = delete;
	~Tailnet() { leave(); }

	// These two wait until they end, which can take seconds. The step and the code
	// of the last error are in getErrorDetail().
	Error join(const Computer& computer, const std::string& authKey);
	Error connect(const Computer& computer);
	void leave();

	bool isJoined() const { return network != nullptr; }
	const std::string& getErrorDetail() const { return errorDetail; }
	// It has to be called often while it is joined
	void poll();

	// Null if there is no open connection
	Stream* getStream();
	void disconnect();

	// From any thread: ends every wait at once, now and later. It is not undone.
	static void cancelAll();

private:
	struct TunnelStream : Stream
	{
		StreamResult read(char* data, size_t size) override;
		StreamResult write(const char* data, size_t size) override;
		// libts3ds says "try again" if lwIP queued the bytes but could not send them yet
		bool isPendingWriteEmpty() const override { return false; }
		ts3ds_conn* connection = nullptr;
	};

	Error fail(Error error, const char* stepName, int code);

	ts3ds* network = nullptr;
	TunnelStream stream;
	std::string errorDetail;
};
