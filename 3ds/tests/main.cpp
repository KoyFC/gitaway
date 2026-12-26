#include "check.hpp"

void testJsonReader();
void testApi();
void testConfig();
void testDnsQuery();
void testHttpRequest();
void testPatch();

int main()
{
	testJsonReader();
	testApi();
	testConfig();
	testDnsQuery();
	testHttpRequest();
	testPatch();

	if (failures > 0)
	{
		printf("%d checks failed\n", failures);
		return 1;
	}
	printf("All tests passed\n");
	return 0;
}
