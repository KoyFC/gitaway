#include "keyboard.hpp"

#include <3ds.h>

namespace {

// In UTF-16 code units, which take up to 3 bytes each in UTF-8
constexpr int MAX_UNITS = 500;

} // namespace

std::optional<std::string> askCommitMessage(const std::string& draft)
{
	SwkbdState keyboard;
	swkbdInit(&keyboard, SWKBD_TYPE_NORMAL, 2, MAX_UNITS);
	swkbdSetFeatures(&keyboard, SWKBD_MULTILINE | SWKBD_DARKEN_TOP_SCREEN | SWKBD_DEFAULT_QWERTY);
	swkbdSetValidation(&keyboard, SWKBD_NOTEMPTY_NOTBLANK, 0, 0);
	swkbdSetInitialText(&keyboard, draft.c_str());
	swkbdSetHintText(&keyboard, "Commit message");

	char text[MAX_UNITS * 3 + 1] = "";
	const SwkbdButton button = swkbdInputText(&keyboard, text, sizeof(text));
	const SwkbdResult result = swkbdGetResult(&keyboard);
	// libctru copies the text for any result, but only if the keyboard left one
	const bool wasInterrupted = (result == SWKBD_HOMEPRESSED || result == SWKBD_POWERPRESSED)
		&& keyboard.text_offset >= 0;
	if (button != SWKBD_BUTTON_RIGHT && !wasInterrupted)
		return std::nullopt;

	std::string message = text;
	if (message.find_first_not_of(" \n") == std::string::npos)
		return std::nullopt;
	return message;
}
