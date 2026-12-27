#pragma once

#include "selection.hpp"

#include <map>
#include <string>

// A repo of one computer. Repo ids come from the path, so two computers can have
// the same one. The computer is its device key: no two of config.txt share it,
// and it stays when the name, the address or the order of the computers change.
struct RepoRef
{
	std::string computer;
	std::string repo;

	auto operator<=>(const RepoRef&) const = default;
};

// What is kept of each repo while the app is open, whatever computer is in use
class KeptRepos
{
public:
	Selection& getSelection(const RepoRef& repo) { return selections[repo]; }
	// The same, to read it: a new one if the repo has none
	const Selection& findSelection(const RepoRef& repo) const;

	// Empty if there is no message
	const std::string& getDraft(const RepoRef& repo) const { return find(drafts, repo); }
	void setDraft(const RepoRef& repo, std::string message) { drafts[repo] = std::move(message); }

	// The id of the commit that was sent and has no answer yet, or empty
	const std::string& getUnresolved(const RepoRef& repo) const { return find(unresolved, repo); }
	void setUnresolved(const RepoRef& repo, std::string operation) { unresolved[repo] = std::move(operation); }
	// It was not made, and the message is kept
	void forgetUnresolved(const RepoRef& repo) { unresolved.erase(repo); }
	// It was made, so the message is not needed
	void forgetCommit(const RepoRef& repo);

	// If closing the app would lose a message or the answer of a commit
	bool hasUnsent() const;

private:
	static const std::string& find(const std::map<RepoRef, std::string>& values, const RepoRef& repo);

	std::map<RepoRef, Selection> selections;
	std::map<RepoRef, std::string> drafts;
	std::map<RepoRef, std::string> unresolved;
};
