#include "ui.hpp"

#include "utf8.hpp"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

namespace ui {

namespace {

constexpr float LINE_HEIGHT = 30.0f;
constexpr std::string_view ELLIPSIS = "...";

// Each character is measured and prepared only once
struct Glyph
{
	uint32_t character;
	// Its place in the font. The font is split in many small textures, in this order.
	int fontIndex;
	C2D_Text text;
};

struct QueuedGlyph
{
	const Glyph* glyph;
	float x;
	float y;
	float scaleX;
	float scaleY;
	u32 color;
};

constexpr size_t MAX_GLYPHS = 512;
// A power of two bigger than MAX_GLYPHS, so there are always free slots
constexpr size_t SLOT_COUNT = 1024;

C3D_RenderTarget* topTarget;
C3D_RenderTarget* bottomTarget;
C2D_TextBuf textBuffer;
Glyph glyphs[MAX_GLYPHS];
size_t glyphCount;
const Glyph* slots[SLOT_COUNT];
std::vector<QueuedGlyph> queue;

// Text is drawn at the end of each screen and grouped by texture. In reading
// order, almost every letter would need to change the texture, which is slow.
void flushText()
{
	std::sort(queue.begin(), queue.end(), [](const QueuedGlyph& a, const QueuedGlyph& b) {
		return a.glyph->fontIndex < b.glyph->fontIndex;
	});
	for (const QueuedGlyph& item : queue)
	{
		// Between two pixels, the letters would look blurred
		const float x = std::round(item.x);
		const float y = std::round(item.y);
		C2D_DrawText(&item.glyph->text, C2D_WithColor, x, y, 0.5f, item.scaleX, item.scaleY, item.color);
	}
	queue.clear();
}

const Glyph& getGlyph(uint32_t character)
{
	// For the font, a line break is not a character. File names can have them.
	if (character < 0x20 || character == 0x7F)
		character = REPLACEMENT_CHARACTER;

	size_t slot = character % SLOT_COUNT;
	while (slots[slot] && slots[slot]->character != character)
		slot = (slot + 1) % SLOT_COUNT;
	if (slots[slot])
		return *slots[slot];

	if (glyphCount == MAX_GLYPHS)
	{
		// The queue points to the glyphs that are going to be replaced
		flushText();
		C2D_TextBufClear(textBuffer);
		std::fill(std::begin(slots), std::end(slots), nullptr);
		glyphCount = 0;
		slot = character % SLOT_COUNT;
	}

	std::string text;
	appendUtf8(text, character);
	Glyph& glyph = glyphs[glyphCount++];
	glyph.character = character;
	glyph.fontIndex = C2D_FontGlyphIndexFromCodePoint(nullptr, character);
	C2D_TextParse(&glyph.text, textBuffer, text.c_str());
	slots[slot] = &glyph;
	return glyph;
}

void beginScreen(C3D_RenderTarget* target)
{
	flushText();
	C2D_TargetClear(target, color::BACKGROUND);
	C2D_SceneBegin(target);
}

// How many bytes of the text fit in the width
size_t fitStart(std::string_view text, float scale, float maxWidth)
{
	const char* p = text.data();
	const char* end = p + text.size();
	float width = 0.0f;
	while (p < end)
	{
		const char* start = p;
		width += getGlyph(decodeUtf8(p, end)).text.width * scale;
		if (width > maxWidth)
			return static_cast<size_t>(start - text.data());
	}
	return text.size();
}

} // namespace

bool init()
{
	C3D_Init(C3D_DEFAULT_CMDBUF_SIZE);
	C2D_Init(C2D_DEFAULT_MAX_OBJECTS);
	C2D_Prepare();
	topTarget = C2D_CreateScreenTarget(GFX_TOP, GFX_LEFT);
	bottomTarget = C2D_CreateScreenTarget(GFX_BOTTOM, GFX_LEFT);
	textBuffer = C2D_TextBufNew(MAX_GLYPHS);
	return topTarget && bottomTarget && textBuffer;
}

void exit()
{
	if (textBuffer)
		C2D_TextBufDelete(textBuffer);
	C2D_Fini();
	C3D_Fini();
}

void beginFrame()
{
	C3D_FrameBegin(C3D_FRAME_SYNCDRAW);
}

void endFrame()
{
	flushText();
	C3D_FrameEnd(0);
}

void beginTop()
{
	beginScreen(topTarget);
}

void beginBottom()
{
	beginScreen(bottomTarget);
}

void drawRect(float x, float y, float width, float height, u32 color)
{
	C2D_DrawRectSolid(x, y, 0.5f, width, height, color);
}

float measureText(std::string_view text, float scale)
{
	const char* p = text.data();
	const char* end = p + text.size();
	float width = 0.0f;
	while (p < end)
		width += getGlyph(decodeUtf8(p, end)).text.width * scale;
	return width;
}

void drawText(std::string_view text, float x, float y, float scale, u32 color)
{
	const char* p = text.data();
	const char* end = p + text.size();
	while (p < end)
	{
		const Glyph& glyph = getGlyph(decodeUtf8(p, end));
		queue.push_back({&glyph, x, y, scale, scale, color});
		x += glyph.text.width * scale;
	}
}

void drawTextCut(std::string_view text, float x, float y, float scale, u32 color, float maxWidth, Cut cut)
{
	float width = measureText(text, scale);
	if (width <= maxWidth)
		return drawText(text, x, y, scale, color);

	const float ellipsisWidth = measureText(ELLIPSIS, scale);
	if (cut == Cut::End)
	{
		text = text.substr(0, fitStart(text, scale, maxWidth - ellipsisWidth));
		drawText(text, x, y, scale, color);
		drawText(ELLIPSIS, x + measureText(text, scale), y, scale, color);
		return;
	}

	const char* p = text.data();
	const char* end = p + text.size();
	while (p < end && width > maxWidth - ellipsisWidth)
		width -= getGlyph(decodeUtf8(p, end)).text.width * scale;
	text.remove_prefix(static_cast<size_t>(p - text.data()));
	drawText(ELLIPSIS, x, y, scale, color);
	drawText(text, x + ellipsisWidth, y, scale, color);
}

float drawParagraph(std::string_view text, float x, float y, float scale, u32 color, float maxWidth, int maxLines,
	float indent)
{
	// The line of the indent is there even without text
	if (text.empty() && indent > 0.0f)
		return y + LINE_HEIGHT * scale;
	for (int line = 1; !text.empty(); line++)
	{
		const float nextY = y + LINE_HEIGHT * scale;
		const float lineX = x + indent;
		const float lineWidth = maxWidth - indent;
		indent = 0.0f;
		size_t size = fitStart(text, scale, lineWidth);
		if (line == maxLines || size == text.size())
		{
			drawTextCut(text, lineX, y, scale, color, lineWidth);
			return nextY;
		}

		// Split after a space or a "/", if there is one
		const size_t split = text.substr(0, size).find_last_of(" /");
		if (split != std::string_view::npos)
			size = split + 1;
		else if (size == 0)
			return y;
		drawText(text.substr(0, size), lineX, y, scale, color);
		text.remove_prefix(size);
		y = nextY;
	}
	return y;
}

void drawCell(uint32_t character, float x, float y, float width, float scale, u32 color)
{
	if (character == ' ')
		return;
	const Glyph& glyph = getGlyph(character);
	const float glyphWidth = glyph.text.width * scale;
	const float scaleX = glyphWidth > width ? scale * width / glyphWidth : scale;
	queue.push_back({&glyph, x + (width - glyph.text.width * scaleX) / 2.0f, y, scaleX, scale, color});
}

} // namespace ui
