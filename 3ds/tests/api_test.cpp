#include "api.hpp"
#include "check.hpp"

namespace {

void testTargets()
{
	CHECK(percentEncode("aZ09-._~") == "aZ09-._~");
	CHECK(percentEncode("a b+c&d=e#f%g?h/i") == "a%20b%2Bc%26d%3De%23f%25g%3Fh%2Fi");
	CHECK(percentEncode("\u00f1\U0001F600") == "%C3%B1%F0%9F%98%80");
	CHECK(percentEncode("\r\n") == "%0D%0A");
	CHECK(statusTarget("3f9a") == "/api/status?repo=3f9a");
	CHECK(diffTarget("3f9a", "src/a file.ts") == "/api/diff?repo=3f9a&path=src%2Fa%20file.ts");
}

void testHistory()
{
	CHECK(historyTarget("3f9a") == "/api/history?repo=3f9a");
	CHECK(historyTarget("3f9a", "ab", 50) == "/api/history?repo=3f9a&from=ab&skip=50");
	CHECK(commitDetailsTarget("3f9a", "ab") == "/api/history/commit?repo=3f9a&commit=ab");
	CHECK(historyDiffTarget("3f9a", "ab", "a b") == "/api/history/diff?repo=3f9a&commit=ab&path=a%20b");

	HistoryPage page;
	CHECK(parseHistory(R"({"commits":[{"hash":"ab12","shortHash":"ab","summary":"Fix it","author":"Ann",
		"date":"2026-01-02 03:04","new":1}],"hasMore":true})", page));
	CHECK(page.commits.size() == 1 && page.hasMore);
	CHECK(page.commits[0].hash == "ab12" && page.commits[0].shortHash == "ab" && page.commits[0].summary == "Fix it");
	CHECK(page.commits[0].author == "Ann" && page.commits[0].date == "2026-01-02 03:04");
	CHECK(parseHistory(R"({"commits":[],"hasMore":false})", page) && page.commits.empty() && !page.hasMore);
	CHECK(!parseHistory(R"({"message":"no"})", page));
	CHECK(!parseHistory(R"({"commits":[{"summary":"a"}]})", page));

	CommitDetails details;
	CHECK(parseCommitDetails(R"({"hash":"ab","shortHash":"a","summary":"T","author":"A","date":"d","body":"B\nC",
		"messageTruncated":true,"files":[{"path":"c","oldPath":"b","status":"renamed"}],"total":3,"truncated":true})",
		details));
	CHECK(details.info.hash == "ab" && details.info.summary == "T" && details.body == "B\nC");
	CHECK(details.isMessageCut && details.truncated && details.total == 3);
	CHECK(details.files.size() == 1 && details.files[0].oldPath == "b" && details.files[0].status == FileState::Renamed);
	CHECK(!parseCommitDetails(R"({"hash":"ab"})", details));
	CHECK(!parseCommitDetails(R"({"files":[]})", details));
}

void testRepoList()
{
	RepoList list;
	CHECK(parseRepoList(R"({"repos":[{"id":"1","name":"a","branch":"main"},
		{"id":"2","name":"b/c","branch":null,"new":[1]}],"truncated":true})", list));
	CHECK(list.repos.size() == 2);
	CHECK(list.repos[0].branch == "main");
	CHECK(list.repos[1].name == "b/c" && !list.repos[1].branch);
	CHECK(list.truncated);

	CHECK(parseRepoList(R"({"repos":[],"truncated":false})", list) && list.repos.empty());
	CHECK(!parseRepoList(R"({"status":"ok"})", list));
	CHECK(!parseRepoList(R"({"repos":[{"id":"1"}]})", list));
	CHECK(!parseRepoList(R"({"repos":[{"id":"1","name":"a"}])", list));
	CHECK(!parseRepoList("<html>", list));
}

void testRepoStatus()
{
	RepoStatus status;
	CHECK(parseRepoStatus(R"({"branch":null,"files":[
		{"path":"a.ts","status":"modified","blocked":null},
		{"path":"c.ts","oldPath":"b.ts","status":"renamed"},
		{"path":"d","status":"untracked"},
		{"path":"e","status":"something new"}],"total":300,"truncated":true})", status));
	CHECK(!status.branch);
	CHECK(status.files.size() == 4 && status.total == 300 && status.truncated);
	CHECK(status.files[0].status == FileState::Modified && !status.files[0].oldPath);
	CHECK(!status.files[0].blocked && !status.files[1].blocked);
	CHECK(status.files[1].oldPath == "b.ts" && status.files[1].status == FileState::Renamed);
	CHECK(status.files[2].status == FileState::Untracked);
	CHECK(status.files[3].status == FileState::Unknown);
	CHECK(!parseRepoStatus(R"({"branch":"main"})", status));
	CHECK(!parseRepoStatus(R"({"files":[{"path":"a"}]})", status));
}

void testFileDiff()
{
	FileDiff diff;
	CHECK(parseFileDiff(R"({"path":"a","status":"modified","kind":"text",
		"patch":"@@ -1 +1 @@\n-one\n+two\n","truncated":true})", diff));
	CHECK(diff.kind == DiffKind::Text && diff.status == FileState::Modified && diff.truncated);
	CHECK(diff.patch == "@@ -1 +1 @@\n-one\n+two\n" && !diff.oldPath);

	CHECK(parseFileDiff(R"({"path":"b","oldPath":"a","status":"renamed","kind":"text","patch":"","truncated":false})", diff));
	CHECK(diff.oldPath == "a" && diff.patch == "" && !diff.truncated);
	CHECK(parseFileDiff(R"({"path":"a","status":"added","kind":"binary","patch":null,"truncated":false})", diff));
	CHECK(diff.kind == DiffKind::Binary && !diff.patch);
	CHECK(parseFileDiff(R"({"path":"a","status":"added","kind":"new kind","patch":null})", diff));
	CHECK(diff.kind == DiffKind::Unknown);
	CHECK(!parseFileDiff(R"({"path":"a","status":"added","kind":"text","patch":null})", diff));
	CHECK(!parseFileDiff(R"({"repos":[]})", diff));
}

void testRequestBodies()
{
	CHECK(escapeJson("a \"b\" \\c\nd\te") == "a \\\"b\\\" \\\\c\\u000Ad\\u0009e");
	CHECK(escapeJson("\u00f1\u20ac\U0001F600") == "\u00f1\u20ac\U0001F600");
	CHECK(escapeJson("\x7F") == "\\u007F");
	for (int byte = 0; byte < 0x20; byte++)
	{
		char expected[7];
		snprintf(expected, sizeof(expected), "\\u%04X", byte);
		CHECK(escapeJson(std::string(1, static_cast<char>(byte))) == expected);
	}

	CHECK(commitTarget("3f9a", "0b") == "/api/commit?repo=3f9a&snapshot=0b");
	CHECK(commitBody("3f9a", "0b", {"01ab", "02cd"}, "one\ntwo \"\u00f1\"", "7c")
		== "{\"repo\":\"3f9a\",\"snapshot\":\"0b\",\"files\":[\"01ab\",\"02cd\"],"
			"\"message\":\"one\\u000Atwo \\\"\u00f1\\\"\",\"operation\":\"7c\"}");
	CHECK(cancelBody("3f9a", "7c") == "{\"repo\":\"3f9a\",\"operation\":\"7c\"}");
}

void testWriteResponses()
{
	RepoList list;
	CHECK(parseRepoList(R"({"repos":[],"truncated":false,"canWrite":true})", list) && list.canWrite);
	// An older server does not say it
	CHECK(parseRepoList(R"({"repos":[],"truncated":false})", list) && !list.canWrite);

	// Each repo says it, whatever the list says
	CHECK(parseRepoList(R"({"repos":[{"id":"1","name":"a","canWrite":true},{"id":"2","name":"b","canWrite":false}],
		"canWrite":false})", list) && list.canWriteIn(list.repos[0]) && !list.canWriteIn(list.repos[1]));
	CHECK(parseRepoList(R"({"repos":[{"id":"1","name":"a","canWrite":false}],"canWrite":true})", list)
		&& !list.canWriteIn(list.repos[0]));
	// An older server only says it for all of them
	CHECK(parseRepoList(R"({"repos":[{"id":"1","name":"a"}],"canWrite":true})", list)
		&& list.canWriteIn(list.repos[0]));
	CHECK(parseRepoList(R"({"repos":[{"id":"1","name":"a"}],"canWrite":false})", list)
		&& !list.canWriteIn(list.repos[0]));

	RepoStatus status;
	CHECK(parseRepoStatus(R"({"files":[{"path":"a","status":"added","version":"01ab"}],
		"snapshot":"0b1c"})", status));
	CHECK(status.files[0].version == "01ab" && status.snapshot == "0b1c");
	CHECK(parseRepoStatus(R"({"files":[{"path":"a","status":"added"}]})", status));
	CHECK(status.files[0].version.empty() && status.snapshot.empty());

	FileDiff diff;
	CHECK(parseFileDiff(R"({"path":"a","status":"added","kind":"binary","patch":null,"version":"01ab"})", diff));
	CHECK(diff.version == "01ab");
	CHECK(parseFileDiff(R"({"path":"a","status":"added","kind":"binary","patch":null})", diff) && diff.version.empty());

	CHECK(parseRepoStatus(R"({"files":[{"path":"a","status":"added","blocked":"only-copy"},
		{"path":"b","status":"added","blocked":"a code from later"}]})", status));
	CHECK(status.files[0].blocked == "only-copy" && status.files[1].blocked == "a code from later");

	CommitPreview preview;
	CHECK(parseCommitPreview(R"({"branch":"main"})", preview) && preview.branch == "main");
	CHECK(!parseCommitPreview("{}", preview));
	CHECK(!parseCommitPreview(R"({"branch":null})", preview));
	CHECK(!parseCommitPreview(R"({"branch":"main")", preview));

	std::optional<std::string> hash;
	CHECK(parseCommitHash(R"({"hash":"abc1234"})", hash) && hash == "abc1234");
	CHECK(parseCommitHash(R"({"hash":null})", hash) && !hash);
	for (const char* json : {"{}", R"({"hash":1})", R"({"hash":""})", R"({"hash":"abc1234")", "<html>", ""})
	{
		hash = "old";
		CHECK(!parseCommitHash(json, hash) && !hash);
	}
}

} // namespace

void testApi()
{
	testTargets();
	testHistory();
	testRepoList();
	testRepoStatus();
	testFileDiff();
	testRequestBodies();
	testWriteResponses();

	CHECK(parseErrorMessage(R"({"message":"Not found"})") == "Not found");
	CHECK(parseErrorMessage("<html>").empty());
	CHECK(parseErrorMessage("").empty());
}
