#include "check.hpp"

void testJsonReader();

int main()
{
	testJsonReader();

	if (failures > 0)
	{
		printf("%d checks failed\n", failures);
		return 1;
	}
	printf("All tests passed\n");
	return 0;
}
