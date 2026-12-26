#include "app.hpp"
#include "network.hpp"
#include "ui.hpp"

#include <3ds.h>

namespace {

void run()
{
	App app;

	while (aptMainLoop())
	{
		hidScanInput();
		Input input = {};
		input.down = hidKeysDown();
		input.repeated = hidKeysDownRepeat();
		hidCircleRead(&input.circle);
		hidTouchRead(&input.touch);
		if (input.down & KEY_START)
			break;

		app.update(input);

		ui::beginFrame();
		ui::beginTop();
		app.drawTop();
		ui::beginBottom();
		app.drawBottom();
		ui::endFrame();
	}
}

} // namespace

int main()
{
	gfxInitDefault();
	hidSetRepeatParameters(20, 4);
	network::init();

	if (ui::init())
		run();

	ui::exit();
	network::exit();
	gfxExit();
	return 0;
}
