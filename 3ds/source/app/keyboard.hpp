#pragma once

#include <optional>
#include <string>

// Shows the keyboard of the system, which starts with the draft, and waits for it.
// Returns the new draft, or nothing to keep the one that there was. It can't be
// called while a frame is being drawn.
std::optional<std::string> askCommitMessage(const std::string& draft);
