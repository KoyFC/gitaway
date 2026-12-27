#include "tailnet.hpp"

#include "dns_query.hpp"
#include "root_certificates.hpp"

#include <3ds.h>
#include <mbedtls/platform.h>
#include <mbedtls/platform_time.h>
#include <psa/crypto.h>
#include <ts3ds.h>

#include <arpa/inet.h>
#include <atomic>
#include <cstring>
#include <netdb.h>
#include <vector>

namespace {

constexpr char STATE_PATH[] = "sdmc:/3ds/gitaway/tailscale.state";
constexpr char DEVICE_NAME[] = "gitaway-3ds";
constexpr unsigned CONNECT_TIMEOUT_MS = 15'000;

constexpr uint64_t DNS_TIMEOUT_MS = 10'000;
constexpr s64 DNS_WAIT_NS = 2'000'000;
// The console rejects any other size
constexpr size_t DNS_TABLE_BYTES = 336;

std::atomic<bool> isCancelled = false;

uint64_t getTimeMs()
{
	return svcGetSystemTick() / static_cast<uint64_t>(CPU_TICKS_PER_MSEC);
}

// The DNS servers that the console got from the Wi-Fi. Empty in the emulator.
std::vector<sockaddr_in> getDnsServers()
{
	unsigned char table[DNS_TABLE_BYTES] = {};
	socklen_t size = sizeof(table);
	std::vector<sockaddr_in> servers;
	if (SOCU_GetNetworkOpt(SOL_CONFIG, NETOPT_DNS_TABLE, table, &size) != 0)
		return servers;

	for (size_t i = 0; i + sizeof(SOCU_DNSTableEntry) <= size; i += sizeof(SOCU_DNSTableEntry))
	{
		SOCU_DNSTableEntry entry;
		memcpy(&entry, table + i, sizeof(entry));
		if (entry.ip.s_addr == INADDR_ANY || entry.ip.s_addr == INADDR_NONE)
			continue;
		sockaddr_in server = {};
		server.sin_family = AF_INET;
		server.sin_port = htons(53);
		server.sin_addr = entry.ip;
		servers.push_back(server);
	}
	return servers;
}

} // namespace

// Mbed TLS and libts3ds call these functions

extern "C" time_t ts3ds_time(time_t* out);

extern "C" mbedtls_ms_time_t mbedtls_ms_time()
{
	return static_cast<mbedtls_ms_time_t>(getTimeMs());
}

extern "C" int mbedtls_platform_get_entropy(psa_driver_get_entropy_flags_t flags, size_t* bits, unsigned char* data, size_t size)
{
	if (flags != 0)
		return PSA_ERROR_NOT_SUPPORTED;
	if (R_FAILED(sslcGenerateRandomData(data, size)))
		return PSA_ERROR_INSUFFICIENT_ENTROPY;
	*bits = size * 8;
	return PSA_SUCCESS;
}

extern "C" int ts3ds_app_resolve(const char* host, uint32_t* ipv4)
{
	const std::vector<sockaddr_in> servers = getDnsServers();
	if (servers.empty())
	{
		// It can't be cancelled, but the emulator answers at once
		const hostent* found = gethostbyname(host);
		if (!found || found->h_addrtype != AF_INET)
			return -1;
		memcpy(ipv4, found->h_addr_list[0], sizeof(*ipv4));
		*ipv4 = ntohl(*ipv4);
		return 0;
	}

	uint16_t id = 0;
	if (R_FAILED(sslcGenerateRandomData(reinterpret_cast<u8*>(&id), sizeof(id))))
		return -1;
	const uint64_t startTime = getTimeMs();
	DnsQuery query;
	DnsResult result = query.start(host, servers, id, startTime);
	while (result == DnsResult::Pending && !isCancelled && getTimeMs() - startTime < DNS_TIMEOUT_MS)
	{
		svcSleepThread(DNS_WAIT_NS);
		result = query.update(getTimeMs());
	}
	*ipv4 = query.getAddress();
	return result == DnsResult::Found ? 0 : -1;
}

StreamResult Tailnet::TunnelStream::read(char* data, size_t size)
{
	const ssize_t received = ts3ds_conn_read(connection, data, size);
	if (received > 0)
		return {StreamResult::State::Done, static_cast<size_t>(received)};
	if (received == TS3DS_ERR_AGAIN)
		return {StreamResult::State::Pending};
	if (received == 0 || received == TS3DS_ERR_CLOSED)
		return {StreamResult::State::Closed};
	return {StreamResult::State::Failed, 0, static_cast<int>(received)};
}

StreamResult Tailnet::TunnelStream::write(const char* data, size_t size)
{
	const ssize_t sent = ts3ds_conn_write(connection, data, size);
	if (sent > 0)
		return {StreamResult::State::Done, static_cast<size_t>(sent)};
	if (sent == 0 || sent == TS3DS_ERR_AGAIN)
		return {StreamResult::State::Pending};
	if (sent == TS3DS_ERR_CLOSED)
		return {StreamResult::State::Closed};
	return {StreamResult::State::Failed, 0, static_cast<int>(sent)};
}

Tailnet::Error Tailnet::join(const Computer& computer, const std::string& authKey)
{
	// The clock of the console can be wrong, but Tailscale tells the time
	mbedtls_platform_set_time(ts3ds_time);
	const psa_status_t cryptoStatus = psa_crypto_init();
	if (cryptoStatus != PSA_SUCCESS)
		return fail(Error::Internal, "crypto", static_cast<int>(cryptoStatus));

	const std::string target = formatAddress(computer.address);
	ts3ds_config options;
	ts3ds_config_init(&options);
	options.auth_key = authKey.empty() ? nullptr : authKey.c_str();
	options.hostname = DEVICE_NAME;
	options.state_path = STATE_PATH;
	options.connect_timeout_ms = CONNECT_TIMEOUT_MS;
	options.root_certificates = ROOT_CERTIFICATES;
	options.target = target.c_str();

	network = ts3ds_new(&options);
	if (!network)
		return fail(Error::Internal, "start", TS3DS_ERR_MEMORY);
	const int result = ts3ds_up(network);
	if (result == TS3DS_OK)
		return Error::None;
	leave();
	switch (result)
	{
	case TS3DS_ERR_AUTH_REQUIRED:
		return fail(Error::NotJoined, "join", result);
	case TS3DS_ERR_NETWORK:
	case TS3DS_ERR_TIMEOUT:
		return fail(Error::Unreachable, "join", result);
	default:
		return fail(Error::Internal, "join", result);
	}
}

Tailnet::Error Tailnet::connect(const Computer& computer)
{
	disconnect();
	const int result = ts3ds_dial_tcp(network, formatAddress(computer.address).c_str(), computer.port, &stream.connection);
	if (result == TS3DS_OK)
		return Error::None;
	stream.connection = nullptr;
	switch (result)
	{
	case TS3DS_ERR_UNSUPPORTED:
		return fail(Error::PcNotFound, "connect", result);
	case TS3DS_ERR_TIMEOUT:
		return fail(Error::PcTimeout, "connect", result);
	case TS3DS_ERR_CLOSED:
		return fail(Error::PcRefused, "connect", result);
	case TS3DS_ERR_NETWORK:
		return fail(Error::Unreachable, "connect", result);
	default:
		return fail(Error::Internal, "connect", result);
	}
}

void Tailnet::leave()
{
	disconnect();
	if (network)
		ts3ds_close(network);
	network = nullptr;
}

void Tailnet::poll()
{
	if (network)
		ts3ds_poll(network);
}

Stream* Tailnet::getStream()
{
	return stream.connection && ts3ds_conn_is_open(stream.connection) ? &stream : nullptr;
}

void Tailnet::disconnect()
{
	if (stream.connection)
		ts3ds_conn_close(stream.connection);
	stream.connection = nullptr;
}

void Tailnet::cancelAll()
{
	isCancelled = true;
	ts3ds_cancel(1);
}

Tailnet::Error Tailnet::fail(Error error, const char* stepName, int code)
{
	errorDetail = std::string(stepName) + " " + std::to_string(code);
	return error;
}
