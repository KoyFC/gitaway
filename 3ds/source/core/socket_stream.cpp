#include "socket_stream.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <cerrno>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {

// The 3DS handles reads of 8 KiB or more in another way, so stay below
constexpr size_t MAX_CALL_BYTES = 4 * 1024;

StreamResult getErrnoResult()
{
	// On the 3DS, ENOTCONN also means that it is still connecting
	if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR || errno == ENOTCONN)
		return {StreamResult::State::Pending};
	return {StreamResult::State::Failed, 0, errno};
}

} // namespace

SocketStream::~SocketStream()
{
	if (socketFd >= 0)
		close(socketFd);
}

bool SocketStream::start(uint32_t address, uint16_t port)
{
	sockaddr_in server = {};
	server.sin_family = AF_INET;
	server.sin_port = htons(port);
	server.sin_addr.s_addr = htonl(address);

	socketFd = socket(AF_INET, SOCK_STREAM, 0);
	if (socketFd >= 0 && fcntl(socketFd, F_SETFL, O_NONBLOCK) >= 0
		&& (connect(socketFd, reinterpret_cast<sockaddr*>(&server), sizeof(server)) == 0 || errno == EINPROGRESS))
		return true;
	error = errno;
	return false;
}

StreamResult SocketStream::isConnected()
{
	pollfd item = {};
	item.fd = socketFd;
	item.events = POLLOUT;
	const int result = poll(&item, 1, 0);
	if (result < 0)
		return getErrnoResult();
	// If it could not connect, the first write tells why. SO_ERROR is not reliable on
	// the 3DS, where the value is not translated to the usual error numbers.
	return {result > 0 && item.revents != 0 ? StreamResult::State::Done : StreamResult::State::Pending};
}

StreamResult SocketStream::read(char* data, size_t size)
{
	const ssize_t received = recv(socketFd, data, std::min(size, MAX_CALL_BYTES), 0);
	if (received < 0)
		return getErrnoResult();
	if (received == 0)
		return {StreamResult::State::Closed};
	return {StreamResult::State::Done, static_cast<size_t>(received)};
}

StreamResult SocketStream::write(const char* data, size_t size)
{
	const ssize_t sent = send(socketFd, data, std::min(size, MAX_CALL_BYTES), 0);
	if (sent <= 0)
		return getErrnoResult();
	return {StreamResult::State::Done, static_cast<size_t>(sent)};
}
