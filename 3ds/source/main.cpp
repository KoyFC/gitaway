#include <3ds.h>
#include <citro2d.h>

namespace {

void drawScreen(C3D_RenderTarget* target, const C2D_Text& text)
{
	C2D_TargetClear(target, C2D_Color32(0x1E, 0x1E, 0x2E, 0xFF));
	C2D_SceneBegin(target);
	C2D_DrawText(&text, C2D_WithColor, 16.0f, 16.0f, 0.5f, 0.6f, 0.6f,
		C2D_Color32(0xFF, 0xFF, 0xFF, 0xFF));
}

} // namespace

int main()
{
	gfxInitDefault();
	C3D_Init(C3D_DEFAULT_CMDBUF_SIZE);
	C2D_Init(C2D_DEFAULT_MAX_OBJECTS);
	C2D_Prepare();

	C3D_RenderTarget* top = C2D_CreateScreenTarget(GFX_TOP, GFX_LEFT);
	C3D_RenderTarget* bottom = C2D_CreateScreenTarget(GFX_BOTTOM, GFX_LEFT);

	C2D_TextBuf textBuf = C2D_TextBufNew(256);
	C2D_Text topText, bottomText;
	C2D_TextParse(&topText, textBuf, "gitaway");
	C2D_TextParse(&bottomText, textBuf, "Press START to exit");
	C2D_TextOptimize(&topText);
	C2D_TextOptimize(&bottomText);

	while (aptMainLoop())
	{
		hidScanInput();
		if (hidKeysDown() & KEY_START)
			break;

		C3D_FrameBegin(C3D_FRAME_SYNCDRAW);
		drawScreen(top, topText);
		drawScreen(bottom, bottomText);
		C3D_FrameEnd(0);
	}

	C2D_TextBufDelete(textBuf);
	C2D_Fini();
	C3D_Fini();
	gfxExit();
	return 0;
}
