// Pairs with "npm run pair" on this PC, as the console would, to try them together.
// Usage: pair_client <config file> [udp port]

#include "config.hpp"
#include "config_edit.hpp"
#include "pairing.hpp"

#include <psa/crypto.h>

#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <sys/stat.h>
#include <thread>

namespace {

constexpr uint32_t LOOPBACK = 0x7F000001;

uint64_t getTime()
{
	const auto time = std::chrono::steady_clock::now().time_since_epoch();
	return static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(time).count());
}

void wait()
{
	std::this_thread::sleep_for(std::chrono::milliseconds(5));
}

int fail(const std::string& message)
{
	fprintf(stderr, "%s\n", message.c_str());
	return 1;
}

// A file that does not exist is read as empty
bool readFile(const char* path, std::string& text)
{
	FILE* file = fopen(path, "rb");
	if (file == nullptr)
		return errno == ENOENT;
	char data[MAX_CONFIG_BYTES];
	const size_t size = fread(data, 1, sizeof(data), file);
	const bool isRead = !ferror(file);
	fclose(file);
	text.assign(data, size);
	return isRead;
}

bool writeFile(const char* path, const std::string& text)
{
	// It has keys
	umask(0077);
	FILE* file = fopen(path, "wb");
	if (file == nullptr)
		return false;
	const bool isWritten = fwrite(text.data(), 1, text.size(), file) == text.size();
	return fclose(file) == 0 && isWritten;
}

} // namespace

int main(int argc, char** argv)
{
	if (argc < 2 || argc > 3)
		return fail("Usage: pair_client <config file> [udp port]");
	// A PC that closes must not end this process without a message
	signal(SIGPIPE, SIG_IGN);
	if (psa_crypto_init() != PSA_SUCCESS)
		return fail("Could not start the crypto");

	const uint16_t port = argc > 2 ? static_cast<uint16_t>(atoi(argv[2])) : PairingSearch::PORT;
	PairingSearch search;
	if (!search.start({{LOOPBACK, port}}, getTime()))
		return fail("Could not search");
	while (search.update(getTime()) && search.getFound().empty())
		wait();
	if (search.getFound().empty())
		return fail("No PC is waiting to pair");

	PairingSession session;
	session.start(search.getFound()[0].endpoint, getTime());
	bool isPinShown = false;
	while (session.update(getTime()) != PairingSession::State::Accepted)
	{
		if (session.getState() == PairingSession::State::Failed)
			return fail("Failed with error " + std::to_string(static_cast<int>(session.getError())));
		if (session.getState() == PairingSession::State::ShowingPin && !isPinShown)
		{
			printf("PIN %s\n", session.getPin().c_str());
			fflush(stdout);
			isPinShown = true;
		}
		wait();
	}
	printf("NAME %s\n", session.getName().c_str());
	fflush(stdout);

	std::string text;
	if (!readFile(argv[1], text))
		return fail("Could not read the config file");
	const ConfigEdit edit = addComputer(text, session.getName(), session.getKey(), false);
	if (edit.status == ConfigEdit::Status::NeedsReplace)
		return fail("There is already a computer with that name");
	if (edit.status != ConfigEdit::Status::Added)
		return fail(edit.problem);
	if (!writeFile(argv[1], edit.text))
		return fail("Could not write the config file");

	session.finish();
	while (session.update(getTime()) != PairingSession::State::Done || session.isOpen())
	{
		if (session.getState() == PairingSession::State::Failed)
			return fail("The PC did not get the confirmation");
		wait();
	}
	printf("DONE\n");
	return 0;
}
