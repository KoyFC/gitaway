#include "check.hpp"

void testJsonReader();
void testApi();
void testConfig();

int main()
{
	testJsonReader();
	testApi();
	testConfig();

	if (failures > 0)
	{
		printf("%d checks failed\n", failures);
		return 1;
	}
	printf("All tests passed\n");
	return 0;
}
