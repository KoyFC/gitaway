#include "dns_query.hpp"

#include <cerrno>
#include <fcntl.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

// UDP can lose the question or the answer
constexpr uint64_t RESEND_INTERVAL_MS = 2'000;

constexpr size_t HEADER_BYTES = 12;
// Type, class, time to live and length
constexpr size_t RECORD_BYTES = 10;
constexpr uint16_t TYPE_A = 1;
constexpr uint16_t TYPE_CNAME = 5;
constexpr uint16_t CLASS_INTERNET = 1;
constexpr int NAME_ERROR = 3;
// The biggest answer in UDP, unless the question allows more
constexpr size_t MAX_ANSWER_BYTES = 512;

uint16_t readNumber(std::string_view text, size_t position)
{
	return static_cast<uint16_t>(static_cast<uint8_t>(text[position]) << 8 | static_cast<uint8_t>(text[position + 1]));
}

void appendNumber(std::string& text, uint16_t number)
{
	text += static_cast<char>(number >> 8);
	text += static_cast<char>(number & 0xFF);
}

// Moves position after the name. It doesn't follow the pointers, so it can't loop.
bool skipName(std::string_view text, size_t& position)
{
	while (position < text.size())
	{
		const uint8_t length = static_cast<uint8_t>(text[position]);
		if ((length & 0xC0) == 0xC0)
		{
			position += 2;
			return position <= text.size();
		}
		if (length > 63)
			return false;
		position += length + 1u;
		if (length == 0)
			return position <= text.size();
	}
	return false;
}

} // namespace

std::string buildDnsQuestion(std::string_view name, uint16_t id)
{
	std::string question;
	appendNumber(question, id);
	appendNumber(question, 0x0100); // The server has to ask other servers if needed
	appendNumber(question, 1);
	question.append(6, '\0');

	while (!name.empty())
	{
		const std::string_view label = name.substr(0, name.find('.'));
		question += static_cast<char>(label.size());
		question += label;
		name.remove_prefix(label.size() < name.size() ? label.size() + 1 : name.size());
	}
	question += '\0';
	appendNumber(question, TYPE_A);
	appendNumber(question, CLASS_INTERNET);
	return question;
}

DnsResult parseDnsAnswer(std::string_view answer, std::string_view question, uint32_t& address)
{
	// The answer repeats the question after its own header
	if (answer.size() < question.size() || question.size() <= HEADER_BYTES)
		return DnsResult::Invalid;
	const uint16_t flags = readNumber(answer, 2);
	const size_t questionBytes = question.size() - HEADER_BYTES;
	if (readNumber(answer, 0) != readNumber(question, 0) || (flags & 0x8000) == 0 || readNumber(answer, 4) != 1
		|| strncasecmp(answer.data() + HEADER_BYTES, question.data() + HEADER_BYTES, questionBytes) != 0
		|| answer.substr(question.size() - 4, 4) != question.substr(question.size() - 4))
		return DnsResult::Invalid;

	const int code = flags & 0x0F;
	if (code != 0)
		return code == NAME_ERROR ? DnsResult::NotFound : DnsResult::ServerFailed;

	size_t position = question.size();
	for (int i = readNumber(answer, 6); i > 0; i--)
	{
		if (!skipName(answer, position) || answer.size() - position < RECORD_BYTES)
			break;
		const uint16_t type = readNumber(answer, position);
		const uint16_t recordClass = readNumber(answer, position + 2);
		const size_t length = readNumber(answer, position + 8);
		position += RECORD_BYTES;
		if (answer.size() - position < length)
			break;
		if (type == TYPE_A && recordClass == CLASS_INTERNET && length == 4)
		{
			address = static_cast<uint32_t>(readNumber(answer, position)) << 16 | readNumber(answer, position + 2);
			return DnsResult::Found;
		}
		// An alias comes first, and then the address of the real name
		if (type != TYPE_CNAME && type != TYPE_A)
			break;
		position += length;
	}
	return readNumber(answer, 6) == 0 ? DnsResult::NotFound : DnsResult::ServerFailed;
}

DnsResult DnsQuery::start(const std::string& name, const std::vector<sockaddr_in>& newServers, uint16_t id, uint64_t now)
{
	reset();
	servers = newServers;
	question = buildDnsQuestion(name, id);

	socketFd = socket(AF_INET, SOCK_DGRAM, 0);
	if (socketFd < 0 || fcntl(socketFd, F_SETFL, O_NONBLOCK) < 0)
		return DnsResult::NetworkFailed;
	return send(now);
}

DnsResult DnsQuery::update(uint64_t now)
{
	char answer[MAX_ANSWER_BYTES];
	sockaddr_in sender = {};
	socklen_t senderSize = sizeof(sender);
	const ssize_t size = recvfrom(socketFd, answer, sizeof(answer), 0, reinterpret_cast<sockaddr*>(&sender), &senderSize);
	// Other errors are of one of the servers, and another one can still answer
	if (size > 0)
	{
		for (const sockaddr_in& server : servers)
		{
			if (server.sin_addr.s_addr != sender.sin_addr.s_addr || server.sin_port != sender.sin_port)
				continue;
			const DnsResult result = parseDnsAnswer({answer, static_cast<size_t>(size)}, question, address);
			if (result == DnsResult::Found || result == DnsResult::NotFound)
				return result;
			if (result == DnsResult::ServerFailed && servers.size() == 1)
				return result;
			break;
		}
	}

	return now - lastSendTime >= RESEND_INTERVAL_MS ? send(now) : DnsResult::Pending;
}

void DnsQuery::reset()
{
	if (socketFd >= 0)
		close(socketFd);
	socketFd = -1;
	nextServer = 0;
	address = 0;
}

DnsResult DnsQuery::send(uint64_t now)
{
	const sockaddr_in& server = servers[nextServer];
	nextServer = (nextServer + 1) % servers.size();
	lastSendTime = now;
	const ssize_t sent = sendto(socketFd, question.data(), question.size(), 0,
		reinterpret_cast<const sockaddr*>(&server), sizeof(server));
	return sent < 0 && errno != EAGAIN && errno != EWOULDBLOCK && servers.size() == 1
		? DnsResult::NetworkFailed : DnsResult::Pending;
}
