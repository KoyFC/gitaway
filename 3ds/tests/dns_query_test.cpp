#include "check.hpp"
#include "dns_query.hpp"

void testDnsQuery()
{
	const std::string question = buildDnsQuestion("a.example", 0x1234);
	const std::string head = "\x12\x34";
	uint32_t address = 0;

	// The question again, a CNAME that is skipped, and the address
	const std::string counts("\x81\x80\0\1\0\2\0\0\0\0", 10);
	const std::string alias("\xC0\x0C\0\5\0\1\0\0\0\0\0\2\xC0\x0C", 14);
	const std::string found("\xC0\x0C\0\1\0\1\0\0\0\0\0\4\x64\x40\0\1", 16);
	const std::string answer = head + counts + question.substr(12) + alias + found;
	CHECK(parseDnsAnswer(answer, question, address) == DnsResult::Found && address == 0x64400001);

	// Cut at any point, it can't be read outside
	for (size_t size = 0; size < answer.size(); size++)
		CHECK(parseDnsAnswer(answer.substr(0, size), question, address) != DnsResult::Found);

	std::string other = answer;
	other[0] = 0;
	CHECK(parseDnsAnswer(other, question, address) == DnsResult::Invalid);
	CHECK(parseDnsAnswer(answer, buildDnsQuestion("b.example", 0x1234), address) == DnsResult::Invalid);

	std::string missing = answer.substr(0, 12) + question.substr(12);
	missing[3] = '\x83';
	missing[7] = 0;
	CHECK(parseDnsAnswer(missing, question, address) == DnsResult::NotFound);
	missing[3] = '\x82';
	CHECK(parseDnsAnswer(missing, question, address) == DnsResult::ServerFailed);

	// A name that points to itself
	const std::string loop = head + std::string("\x81\x80\0\1\0\1\0\0\0\0", 10) + question.substr(12) + "\xC0\x1B";
	CHECK(parseDnsAnswer(loop, question, address) != DnsResult::Found);
}
