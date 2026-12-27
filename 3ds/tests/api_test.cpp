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

} // namespace

void testApi()
{
	testTargets();
	testRepoList();
	testRepoStatus();
	testFileDiff();

	CHECK(parseErrorMessage(R"({"message":"Not found"})") == "Not found");
	CHECK(parseErrorMessage("<html>").empty());
	CHECK(parseErrorMessage("").empty());
}
