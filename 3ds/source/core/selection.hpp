#pragma once

#include "api.hpp"

#include <map>
#include <set>
#include <string>
#include <vector>

// How many of the files that can be checked are checked
enum class Mark
{
	None,
	Some,
	All,
};

// Which files of a repo go in its next commit. Files start checked, so only the
// unchecked paths are kept.
class Selection
{
public:
	bool isChecked(const ChangedFile& file) const;
	// They do nothing to a blocked file
	void toggle(const ChangedFile& file);
	// Unchecks everything if everything is checked, and checks it if not
	void toggleAll(const std::vector<ChangedFile>& files);
	Mark getMark(const std::vector<ChangedFile>& files) const;
	size_t countChecked(const std::vector<ChangedFile>& files) const;
	std::vector<std::string> getCheckedVersions(const std::vector<ChangedFile>& files) const;
	// With each new list of the repo. After a cut list, a path that it didn't have
	// could have been hidden in it, so it only starts checked if nothing was left
	// unchecked there. A path that left a whole list starts again as new.
	void update(const std::vector<ChangedFile>& files, bool isListCut);

private:
	std::set<std::string> unchecked;
	// The paths of the last list, and if each one could be checked. Only if it was cut.
	std::map<std::string, bool> cutList;
};
