#pragma once

#include <string>
#include <string_view>

struct ConfigEdit
{
	enum class Status
	{
		Added,
		// There is a computer with that name, and it can only be changed with canReplace
		NeedsReplace,
		Failed,
	};

	Status status = Status::Failed;
	// The new config.txt. Only with Added.
	std::string text;
	// What is wrong, only with Failed. It never includes a key.
	std::string problem;
};

// Adds a computer to the text of config.txt, keeping the rest of it. With canReplace, the
// key of the computer with that name is changed, and nothing else.
ConfigEdit addComputer(std::string_view text, std::string_view name, std::string_view key, bool canReplace);
