#include "selection.hpp"

#include <algorithm>

bool Selection::isChecked(const ChangedFile& file) const
{
	return !file.blocked && !unchecked.contains(file.path);
}

void Selection::toggle(const ChangedFile& file)
{
	if (!file.blocked && !unchecked.erase(file.path))
		unchecked.insert(file.path);
}

void Selection::toggleAll(const std::vector<ChangedFile>& files)
{
	const bool isAll = getMark(files) == Mark::All;
	for (const ChangedFile& file : files)
		if (!file.blocked && isChecked(file) == isAll)
			toggle(file);
}

Mark Selection::getMark(const std::vector<ChangedFile>& files) const
{
	bool hasChecked = false;
	bool hasUnchecked = false;
	for (const ChangedFile& file : files)
	{
		if (!file.blocked)
			(isChecked(file) ? hasChecked : hasUnchecked) = true;
	}
	if (!hasChecked)
		return Mark::None;
	return hasUnchecked ? Mark::Some : Mark::All;
}

size_t Selection::countChecked(const std::vector<ChangedFile>& files) const
{
	return static_cast<size_t>(std::count_if(files.begin(), files.end(), [this](const ChangedFile& file) {
		return isChecked(file);
	}));
}

std::vector<std::string> Selection::getCheckedVersions(const std::vector<ChangedFile>& files) const
{
	std::vector<std::string> versions;
	for (const ChangedFile& file : files)
		if (isChecked(file))
			versions.push_back(file.version);
	return versions;
}

void Selection::update(const std::vector<ChangedFile>& files, bool isListCut)
{
	const bool isSomeLeftOut = std::any_of(cutList.begin(), cutList.end(), [this](const auto& listed) {
		return listed.second && unchecked.contains(listed.first);
	});
	if (isSomeLeftOut)
		for (const ChangedFile& file : files)
			if (!cutList.contains(file.path))
				unchecked.insert(file.path);

	cutList.clear();
	if (isListCut)
	{
		for (const ChangedFile& file : files)
			cutList.emplace(file.path, !file.blocked);
		return;
	}
	std::erase_if(unchecked, [&files](const std::string& path) {
		return std::none_of(files.begin(), files.end(), [&path](const ChangedFile& file) { return file.path == path; });
	});
}
