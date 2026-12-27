#include "kept_repos.hpp"

#include <algorithm>

const Selection& KeptRepos::findSelection(const RepoRef& repo) const
{
	static const Selection NEW;
	const auto found = selections.find(repo);
	return found == selections.end() ? NEW : found->second;
}

void KeptRepos::forgetCommit(const RepoRef& repo)
{
	unresolved.erase(repo);
	drafts.erase(repo);
}

bool KeptRepos::hasUnsent() const
{
	return !unresolved.empty()
		|| std::any_of(drafts.begin(), drafts.end(), [](const auto& draft) { return !draft.second.empty(); });
}

const std::string& KeptRepos::find(const std::map<RepoRef, std::string>& values, const RepoRef& repo)
{
	static const std::string NONE;
	const auto found = values.find(repo);
	return found == values.end() ? NONE : found->second;
}
