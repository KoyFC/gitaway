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
		input.held = hidKeysHeld();
		hidCircleRead(&input.circle);
		hidTouchRead(&input.touch);

		app.update(input);
		if (app.wantsExit())
			break;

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
