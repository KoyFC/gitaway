#include "app.hpp"

#include "config_file.hpp"
#include "ui.hpp"
#include "widgets.hpp"

#include <mbedtls/platform_util.h>

// Pairing with a PC that runs "npm run pair", which adds it to config.txt

namespace {

namespace color = ui::color;

constexpr float LEFT = 24.0f;
constexpr float WIDTH = ui::TOP_WIDTH - 2.0f * LEFT;
constexpr float PIN_SCALE = 1.5f;

const char* getFailureMessage(PairingStatus::Failure failure)
{
	switch (failure)
	{
	case PairingStatus::Failure::NoWifi:
		return "There is no Wi-Fi connection. Turn it on, or check it in System Settings.";
	case PairingStatus::Failure::Console:
		return "The console could not use the network. Check the Wi-Fi, or close the app and open it again.";
	case PairingStatus::Failure::NotFound:
		return "No PC is waiting to pair. Run npm run pair on it, and check that it is in this Wi-Fi and that its "
			"firewall lets port 8422 in (UDP and TCP).";
	case PairingStatus::Failure::Refused:
		return "Can't connect to the PC. Check that npm run pair is still running, and that its firewall lets TCP "
			"port 8422 in.";
	case PairingStatus::Failure::Timeout:
		return "The PC did not answer in time. Run npm run pair again, and check that its firewall lets TCP port "
			"8422 in.";
	case PairingStatus::Failure::Closed:
		return "The PC closed the connection. It does after 3 wrong PINs, or when its time ends: run npm run pair "
			"again.";
	case PairingStatus::Failure::Invalid:
		return "The answer was not the expected one. Check that the app and the server are of the same version.";
	default:
		return "The console could not do it. Close the app and open it again.";
	}
}

void drawCentered(const std::string& text, float y, float scale, u32 textColor)
{
	ui::drawText(text, (ui::TOP_WIDTH - ui::measureText(text, scale)) / 2.0f, y, scale, textColor);
}

} // namespace

void App::openPairing()
{
	// What was said of the last try is of what was there, and the connection is closed
	if (state != State::Ready)
		forgetComputer();
	else
		stopRequest();
	isClosedBySearch = true;
	screen = Screen::Pair;
	pairing.reset();
	request.startPairing();
	gate.lock();
}

void App::updatePairing(const Input& input)
{
	// A press on the frame where the screen changes was meant for what was drawn before
	const bool isNew = pairing.update(request.getPairing());
	if (gate.isBlocked((input.held & ~STICK_KEYS) != 0) || isNew)
		return;
	if (input.down & KEY_START)
		return pressStart();
	if (input.down)
		isExitArmed = false;

	switch (pairing.press(input.down & KEY_A, input.down & KEY_B, input.down & KEY_X))
	{
	case PairFlow::Action::None:
		return;
	case PairFlow::Action::TryNextPc:
		return request.tryNextPc();
	case PairFlow::Action::Save:
		return savePairing(false);
	case PairFlow::Action::Replace:
		return savePairing(true);
	case PairFlow::Action::Retry:
		pairing.reset();
		request.startPairing();
		gate.lock();
		return;
	case PairFlow::Action::Leave:
		return leavePairing();
	}
}

void App::savePairing(bool canReplace)
{
	std::string key = request.getPairingKey();
	// The connection has just failed, which the next frame says
	if (key.empty())
		return;
	const SaveResult result = saveComputer(ConfigFile(CONFIG_FOLDER), pairing.getName(), key, canReplace);
	mbedtls_platform_zeroize(key.data(), key.size());

	switch (result.status)
	{
	// Only now, so that the PC does not add a console that does not have the key
	case SaveResult::Status::Saved:
		request.finishPairing();
		pairing.saved();
		break;
	case SaveResult::Status::NeedsReplace:
		pairing.needsReplace();
		break;
	case SaveResult::Status::Failed:
		request.cancel();
		pairing.saveFailed(result.problem);
		break;
	}
}

void App::leavePairing()
{
	request.cancel();
	pairing.reset();
	screen = Screen::Computers;
	readConfig();
	searchComputers();
	gate.lock();
}

void App::drawPairingTop() const
{
	const std::string& name = pairing.getName();
	switch (pairing.getView())
	{
	case PairFlow::View::Searching:
	{
		ui::drawText("Pair with a PC", LEFT, 30.0f, ui::TITLE, color::ACCENT);
		ui::drawText("In the server folder of gitaway, on the PC, run:", LEFT, 62.0f, ui::BODY, color::TEXT);
		drawCentered("npm run pair", 90.0f, ui::TITLE, color::TEXT);
		if (name.empty())
			ui::drawText("Looking for it on this Wi-Fi...", LEFT, 126.0f, ui::BODY, color::MUTED);
		else
			ui::drawTextCut("Connecting to " + name + "...", LEFT, 126.0f, ui::BODY, color::MUTED, WIDTH);
		ui::drawParagraph("If it is not found, check that the PC is in this Wi-Fi and that its firewall lets port "
			"8422 in (UDP and TCP).", LEFT, 160.0f, ui::SMALL, color::MUTED, WIDTH, 4);
		break;
	}
	case PairFlow::View::Pin:
		ui::drawTextCut(name, LEFT, 30.0f, ui::TITLE, color::ACCENT, WIDTH);
		drawCentered(formatPin(pairing.getPin()), 80.0f, PIN_SCALE, color::TEXT);
		drawCentered("Type it on the PC", 140.0f, ui::TITLE, color::TEXT);
		if (pairing.getPcCount() > 1)
			drawCentered("Is this not your PC? X tries another one.", 180.0f, ui::BODY, color::MUTED);
		break;
	case PairFlow::View::Accepted:
	{
		ui::drawTextCut(name, LEFT, 30.0f, ui::TITLE, color::ACCENT, WIDTH);
		const float y = ui::drawParagraph("Press A only if the PC says that the PIN is right.", LEFT, 70.0f,
			ui::TITLE, color::WARNING, WIDTH, 3);
		ui::drawParagraph("If it does not say so, press B: something else in this Wi-Fi may be answering.", LEFT,
			y + 16.0f, ui::BODY, color::TEXT, WIDTH, 4);
		break;
	}
	case PairFlow::View::Replace:
		drawTopMessage("Already in config.txt", color::WARNING,
			"A computer has the same name as this PC. Saving replaces its key.", name);
		break;
	case PairFlow::View::Finishing:
		drawTopMessage("Saved", color::ACCENT, "Telling the PC...");
		break;
	case PairFlow::View::Paired:
		ui::drawText("Paired with", LEFT, 70.0f, ui::TITLE, color::STAGED);
		ui::drawTextCut(name, LEFT, 94.0f, ui::TITLE, color::TEXT, WIDTH);
		ui::drawParagraph("If it is not found at first, wait a few seconds and press X in the list of computers.",
			LEFT, 130.0f, ui::BODY, color::MUTED, WIDTH, 4);
		break;
	case PairFlow::View::Failed:
		if (pairing.isSaved())
			drawTopMessage("Pair again", color::ERROR, "The key was saved, but the PC did not confirm that it has "
				"added this console. Pair again: X.");
		else if (!pairing.getSaveProblem().empty())
			drawTopMessage("Could not save", color::ERROR, pairing.getSaveProblem());
		else
			drawTopMessage("Could not pair", color::ERROR, getFailureMessage(pairing.getFailure()));
		break;
	}
}

void App::drawPairingBottom() const
{
	drawBar("Pair");

	const PairFlow::View view = pairing.getView();
	// The one to do now stands out
	const int current = view == PairFlow::View::Searching ? 1 : view == PairFlow::View::Pin ? 2
		: view == PairFlow::View::Accepted || view == PairFlow::View::Replace ? 3 : 0;
	const auto drawStep = [current](int step, const char* text, float y) {
		ui::drawText(text, MARGIN, y, ui::BODY, step == current ? color::TEXT : color::MUTED);
	};
	drawStep(1, "1. On the PC, run npm run pair", 48.0f);
	drawStep(2, "2. Type on the PC the PIN shown above", 74.0f);
	drawStep(3, "3. If it says it is right, press A here", 100.0f);

	switch (view)
	{
	case PairFlow::View::Searching:
		return drawFooterText("B Cancel   START Exit");
	case PairFlow::View::Pin:
		return drawFooterText(pairing.getPcCount() > 1 ? "X Other PC   B Cancel   START Exit" : "B Cancel   START Exit");
	case PairFlow::View::Accepted:
		return drawFooterText("A Save   B Cancel   START Exit");
	case PairFlow::View::Replace:
		return drawFooterText("A Replace   B Cancel   START Exit");
	case PairFlow::View::Finishing:
		return drawFooterText("START Exit");
	case PairFlow::View::Paired:
		return drawFooterText("A Continue   START Exit");
	case PairFlow::View::Failed:
		return drawFooterText("X Try again   B Back   START Exit");
	}
}
