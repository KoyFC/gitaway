#pragma once

#include <citro2d.h>

#include <cstdint>
#include <string_view>

// Drawing functions shared by all the screens. Sizes are in pixels.
namespace ui {

constexpr float TOP_WIDTH = 400.0f;
constexpr float BOTTOM_WIDTH = 320.0f;
constexpr float SCREEN_HEIGHT = 240.0f;

namespace color {

constexpr u32 rgb(uint32_t value)
{
	return C2D_Color32((value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF, 0xFF);
}

constexpr u32 BACKGROUND = rgb(0xF2F2F2);
constexpr u32 BAR = rgb(0xD2D2D2);
constexpr u32 SELECTED = rgb(0xFFE07A);
constexpr u32 TEXT = rgb(0x1A1A1A);
constexpr u32 MUTED = rgb(0x595959);
constexpr u32 ACCENT = rgb(0x005A5F);
constexpr u32 WARNING = rgb(0x8A5200);
constexpr u32 ERROR = rgb(0xB00020);
constexpr u32 STAGED = rgb(0x1B7030);
constexpr u32 UNSTAGED = rgb(0xB04300);
constexpr u32 DELETED = rgb(0x7A101C);

// The diff has the light colors of GitHub Desktop, which need its pale backgrounds
constexpr u32 CODE = rgb(0x24292E);
constexpr u32 CODE_BACKGROUND = rgb(0xFFFFFF);
constexpr u32 ADDED_BACKGROUND = rgb(0xE6FFED);
constexpr u32 ADDED_EDGE = rgb(0x85E89D);
constexpr u32 REMOVED_BACKGROUND = rgb(0xFFEEF0);
constexpr u32 REMOVED_EDGE = rgb(0xFDAEB7);
constexpr u32 HUNK = rgb(0x586069);
constexpr u32 HUNK_BACKGROUND = rgb(0xF1F8FF);
constexpr u32 KEYWORD = rgb(0xD73A49);
constexpr u32 STRING = rgb(0x032F62);
constexpr u32 COMMENT = rgb(0x6A737D);
constexpr u32 NUMBER = rgb(0x005CC5);

} // namespace color

// Text sizes, as scales of the system font
constexpr float TITLE = 0.6f;
constexpr float BODY = 0.5f;
constexpr float SMALL = 0.43f;

enum class Cut
{
	End,
	// For paths, where the end is the most useful part
	Start,
};

// Returns false if there is not enough memory
bool init();
void exit();

void beginFrame();
void endFrame();
void beginTop();
void beginBottom();

void drawRect(float x, float y, float width, float height, u32 color);

float measureText(std::string_view text, float scale);
void drawText(std::string_view text, float x, float y, float scale, u32 color);
// Cuts the text with "..." if it doesn't fit
void drawTextCut(std::string_view text, float x, float y, float scale, u32 color, float maxWidth, Cut cut = Cut::End);
// Splits the text in lines, and returns the y below the last one. The first line
// starts indent to the right.
float drawParagraph(std::string_view text, float x, float y, float scale, u32 color, float maxWidth, int maxLines,
	float indent = 0.0f);
// Draws a character centered in a cell, made narrower if it doesn't fit
void drawCell(uint32_t character, float x, float y, float width, float scale, u32 color);

} // namespace ui
