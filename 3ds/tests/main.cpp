#include "check.hpp"

void testJsonReader();
void testApi();
void testCommitList();
void testComputerList();
void testConfig();
void testConventionalCommit();
void testDiffCache();
void testDiscovery();
void testDnsQuery();
void testHttpRequest();
void testKeptRepos();
void testLanConnection();
void testTlsStream();
void testPatch();
void testPreview();
void testSelection();
void testListView();
void testReleaseGate();
void testMessageLayout();

int main()
{
	testJsonReader();
	testApi();
	testCommitList();
	testComputerList();
	testConfig();
	testConventionalCommit();
	testDiffCache();
	testDiscovery();
	testDnsQuery();
	testHttpRequest();
	testKeptRepos();
	testLanConnection();
	testTlsStream();
	testPatch();
	testPreview();
	testSelection();
	testListView();
	testReleaseGate();
	testMessageLayout();

	if (failures > 0)
	{
		printf("%d checks failed\n", failures);
		return 1;
	}
	printf("All tests passed\n");
	return 0;
}
