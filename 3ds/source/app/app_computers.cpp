#include "app.hpp"

#include "ui.hpp"
#include "widgets.hpp"

#include <cstdio>

// The first screen: the computers of config.txt, and connecting to one of them

namespace {

namespace color = ui::color;

constexpr char CONFIG_PATH[] = "sdmc:/3ds/gitaway/config.txt";
constexpr size_t MAX_CONFIG_BYTES = 4096;

const char* getRouteText(const Computer& computer)
{
	return isTailscaleAddress(computer.address) ? "Tailscale" : "Local network, not encrypted";
}

u32 getRouteColor(const Computer& computer)
{
	return isTailscaleAddress(computer.address) ? color::MUTED : color::WARNING;
}

} // namespace

void App::readConfig()
{
	config = {};
	configError.clear();
	computersView.setCount(0);

	FILE* file = fopen(CONFIG_PATH, "rb");
	if (!file)
	{
		configError = "The file /3ds/gitaway/config.txt was not found on the SD card. The README explains how to create it.";
		return;
	}
	char text[MAX_CONFIG_BYTES];
	const size_t size = fread(text, 1, sizeof(text), file);
	fclose(file);

	Config newConfig;
	const std::optional<std::string> problem = size == sizeof(text) ? "It is too big."
		: parseConfig({text, size}, newConfig);
	if (problem)
	{
		configError = "There is a mistake in /3ds/gitaway/config.txt. " + *problem;
		return;
	}
	config = std::move(newConfig);
	computersView.setCount(static_cast<int>(config.computers.size()));

	// The computer in use can have moved in the file, changed or left it
	bool isStillThere = false;
	for (size_t i = 0; i < config.computers.size(); i++)
		if (isSameServer(config.computers[i], computer))
		{
			isStillThere = true;
			computer = config.computers[i];
			computersView.move(static_cast<int>(i) - computersView.selected);
		}
	if (!isStillThere)
	{
		forgetComputer();
		computer = {};
	}
}

// Drops all that was loaded from the computer in use. What is kept of its repos stays.
void App::forgetComputer()
{
	stopRequest();
	static_cast<ComputerData&>(*this) = {};
	state = State::Ready;
}

void App::openComputer()
{
	const Computer& chosen = config.computers[static_cast<size_t>(computersView.selected)];
	const bool isSame = isSameServer(chosen, computer);
	// Already on its way
	if (isSame && state == State::Loading)
		return;
	if (!isSame)
		forgetComputer();
	computer = chosen;
	connection = {isTailscaleAddress(computer.address) ? Route::Tailscale : Route::Http, computer.key,
		{{computer.address, computer.port}}};
	// What was loaded is still there, and so is the connection
	if (isSame && hasRepos && state == State::Ready)
	{
		screen = Screen::Repos;
		return;
	}
	load();
}

void App::updateComputers(const Input& input)
{
	if (input.down & KEY_B)
	{
		if (state == State::Loading)
		{
			stopRequest();
			state = State::Ready;
		}
		return;
	}
	if (input.down & KEY_X)
	{
		// What was said of the last try is of the file that was there
		if (state != State::Ready)
			forgetComputer();
		return readConfig();
	}
	updateList(computersView, input);
}

void App::drawComputerDetails() const
{
	if (!configError.empty())
		return drawTopMessage("Can't read the computers", color::ERROR, configError);

	const Computer& selected = config.computers[static_cast<size_t>(computersView.selected)];
	const float width = ui::TOP_WIDTH - 48.0f;
	ui::drawTextCut(selected.name, 24.0f, 16.0f, ui::TITLE, color::TEXT, width);
	ui::drawText(getRouteText(selected), 24.0f, 40.0f, ui::BODY, getRouteColor(selected));

	// Only one can be in use
	const bool isInUse = isSameServer(selected, computer);
	const char* title = "Not connected";
	u32 titleColor = color::MUTED;
	std::string text = "Press A to connect.";
	if (isInUse && state == State::Loading)
	{
		title = "Connecting...";
		titleColor = color::ACCENT;
		text = getPhaseMessage(request.getPhase());
		if (text.empty())
			text = "Loading the repos...";
	}
	else if (isInUse && state == State::Failed)
	{
		title = "Can't connect";
		titleColor = color::ERROR;
		text = errorMessage;
	}
	else if (isInUse && hasRepos)
	{
		title = "Connected";
		titleColor = color::STAGED;
		text = "Press A to see its repos.";
	}
	ui::drawText(title, 24.0f, 72.0f, ui::TITLE, titleColor);
	ui::drawParagraph(text, 24.0f, 98.0f, ui::BODY, color::TEXT, width, 8);
}

void App::drawComputerList() const
{
	drawBar("Computers", configError.empty() ? std::to_string(config.computers.size()) : "");
	drawList(computersView, LIST_Y, [this](size_t index, float y) {
		const Computer& item = config.computers[index];
		const std::string_view route = getRouteText(item);
		const float routeX = ui::BOTTOM_WIDTH - 2.0f * MARGIN - ui::measureText(route, ui::SMALL);
		ui::drawTextCut(item.name, MARGIN, y + 4.0f, ui::BODY, color::TEXT, routeX - 2.0f * MARGIN);
		ui::drawText(route, routeX, y + 5.0f, ui::SMALL, getRouteColor(item));
	});

	if (!configError.empty())
		drawFooterText("X Retry   START Exit");
	else if (state == State::Loading)
		drawFooterText("A Connect   B Cancel   START Exit");
	else
		drawFooterText("A Connect   X Reload config   START Exit");
}
