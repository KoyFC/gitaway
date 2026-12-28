#include "app.hpp"

#include "config_file.hpp"
#include "ui.hpp"
#include "widgets.hpp"

#include <algorithm>
#include <cstdio>

// The first screen: the computers of config.txt, and connecting to one of them

namespace {

namespace color = ui::color;

const char* getRouteText(Route route)
{
	switch (route)
	{
	case Route::Tailscale:
		return "Tailscale";
	case Route::Lan:
		return "Local network, encrypted";
	default:
		return "Local network, not encrypted";
	}
}

u32 getRouteColor(Route route)
{
	switch (route)
	{
	case Route::Tailscale:
		return color::MUTED;
	case Route::Lan:
		return color::ACCENT;
	default:
		return color::WARNING;
	}
}

constexpr char NO_WIFI[] = "There is no Wi-Fi connection. Turn it on, or check it in System Settings. Then press X.";
constexpr char NOT_SEARCHED[] = "The console could not search the local network. Press X to try again.";
constexpr char NOTHING_FOUND[] = "Nothing was found on this Wi-Fi. Check that the PC is in it, that its config.json "
	"has \"lan\" and the key here, and that its firewall lets port 8421 in (UDP and TCP). X searches again, Y pairs.";

} // namespace

void App::readConfig()
{
	config = {};
	configError.clear();

	std::string text;
	const ConfigFile::Status status = ConfigFile(CONFIG_FOLDER).read(text);
	if (status != ConfigFile::Status::Found)
	{
		computers.setComputers({});
		configError = status == ConfigFile::Status::Missing
			? "The file /3ds/gitaway/config.txt was not found on the SD card. Press Y to pair with your PC, or create "
				"it as the README explains."
			: "The file /3ds/gitaway/config.txt could not be read.";
		return;
	}

	Config newConfig;
	const std::optional<std::string> problem = text.size() >= MAX_CONFIG_BYTES ? "It is too big."
		: parseConfig(text, newConfig);
	if (problem)
	{
		computers.setComputers({});
		configError = "There is a mistake in /3ds/gitaway/config.txt. " + *problem;
		return;
	}
	config = std::move(newConfig);
	std::vector<ListedComputer> listed;
	for (const Computer& item : config.computers)
		listed.push_back({item.key, isTailscaleAddress(item.address),
			item.address != 0 && !isTailscaleAddress(item.address)});
	computers.setComputers(std::move(listed));

	// The computer in use can have changed in the file, or left it
	bool isStillThere = false;
	for (const Computer& item : config.computers)
		if (item.key == computer.key && (connection.route == Route::Lan
				|| connection.endpoints.front() == Endpoint{item.address, item.port}))
		{
			isStillThere = true;
			computer = item;
		}
	if (!isStillThere)
	{
		forgetComputer();
		computer = {};
		connection = {};
	}
}

// Drops all that was loaded from the computer in use. What is kept of its repos stays.
void App::forgetComputer()
{
	stopRequest();
	static_cast<ComputerData&>(*this) = {};
	state = State::Ready;
}

// It leaves Tailscale, and the connection that was open
void App::searchComputers()
{
	if (config.computers.empty())
		return;
	std::vector<std::string> keys;
	for (const Computer& item : config.computers)
		keys.push_back(item.key);
	searchError = RequestError::None;
	isClosedBySearch = true;
	computers.startSearch();
	request.search(keys);
}

bool App::updateSearch()
{
	if (computers.getSearchStatus() != SearchStatus::Searching)
		return false;
	const SearchState search = request.getSearch();
	searchError = search.error;
	return computers.setFound(search.found, search.isFinished);
}

Connection App::getConnection(const ComputerRow& row) const
{
	const Computer& item = config.computers[row.computer];
	if (row.route == Route::Lan)
		return {row.route, item.key, computers.getEndpoints(row.computer)};
	return {row.route, item.key, {{item.address, item.port}}};
}

// Only one way to one computer can be
bool App::isInUse(const ComputerRow& row) const
{
	return config.computers[row.computer].key == computer.key && row.route == connection.route;
}

void App::openComputer()
{
	const ComputerRow* selected = computers.getSelected();
	if (!selected)
		return;
	const ComputerRow row = *selected;
	Connection chosen = getConnection(row);
	// The search can find it at other addresses, but it is the same computer: it has the key
	const bool isSame = isInUse(row) && (row.route == Route::Lan || chosen.endpoints == connection.endpoints);
	// Already on its way
	if (isSame && state == State::Loading)
		return;
	// Also for another way to the same one, which can be another server
	if (!isSame)
		forgetComputer();
	computer = config.computers[row.computer];
	connection = std::move(chosen);
	// What was loaded is still there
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
		// What was said of the last try is of what was there
		if (state != State::Ready)
			forgetComputer();
		readConfig();
		return searchComputers();
	}
	if (input.down & KEY_Y)
		return openPairing();

	if (input.repeated & KEY_UP)
		computers.move(-1);
	if (input.repeated & KEY_DOWN)
		computers.move(1);
	if (input.repeated & (KEY_LEFT | KEY_L))
		computers.move(-computers.getView().rows);
	if (input.repeated & (KEY_RIGHT | KEY_R))
		computers.move(computers.getView().rows);

	bool isOpened = input.down & KEY_A;
	if (input.down & KEY_TOUCH)
	{
		const ListHit hit = hitList(computers.getView(), false, static_cast<float>(input.touch.px),
			static_cast<float>(input.touch.py));
		if (hit.part == ListPart::Row)
		{
			// The first touch selects a row, and the second one opens it
			const bool wasSelected = computers.getSelected() && hit.index == computers.getView().selected;
			isOpened = computers.select(static_cast<size_t>(hit.index)) && wasSelected;
		}
	}
	if (isOpened)
		openSelected();
}

void App::drawComputerDetails() const
{
	if (!configError.empty())
		return drawTopMessage("Can't read the computers", color::ERROR, configError);

	const float width = ui::TOP_WIDTH - 48.0f;
	const ComputerRow* row = computers.getSelected();
	// Only if it did not find any, or could not look
	const char* searchText = nullptr;
	if (searchError == RequestError::NoWifi)
		searchText = NO_WIFI;
	else if (searchError != RequestError::None)
		searchText = NOT_SEARCHED;
	else if (computers.getSearchStatus() == SearchStatus::Done && !computers.hasFound())
		searchText = NOTHING_FOUND;

	if (!row)
	{
		if (computers.getSearchStatus() == SearchStatus::Searching)
			return drawTopMessage("Searching...", color::ACCENT, "Looking for your computers on this Wi-Fi.");
		if (searchError == RequestError::NoWifi)
			return drawTopMessage("No Wi-Fi", color::ERROR, NO_WIFI);
		const std::vector<ComputerRow>& rows = computers.getRows();
		if (std::any_of(rows.begin(), rows.end(),
				[](const ComputerRow& item) { return item.kind == ComputerRow::Kind::Computer; }))
		{
			drawTopMessage("Choose a computer", color::WARNING, computers.hasSelectedBefore()
					? "The one that was selected is not in the list. Move to choose another, or press X to search again."
					: "What is here is not encrypted, so it is not selected by itself. Press up or down to choose it.");
			if (searchText)
				ui::drawParagraph(searchText, 24.0f, 160.0f, ui::SMALL, color::WARNING, width, 5);
			return;
		}
		return drawTopMessage("No computers found", color::WARNING,
			searchText ? searchText : "Press X to search the local network.");
	}

	const Computer& selected = config.computers[row->computer];
	ui::drawTextCut(selected.name, 24.0f, 12.0f, ui::TITLE, color::TEXT, width);
	ui::drawText(getRouteText(row->route), 24.0f, 36.0f, ui::BODY, getRouteColor(row->route));

	const bool isUsed = isInUse(*row);
	const char* title = row->route == Route::Lan ? "Available" : "Not connected";
	u32 titleColor = color::MUTED;
	std::string text = "Press A to connect.";
	if (row->route == Route::Http)
		text = "Anyone in this Wi-Fi could read the key and your code. Press A to connect anyway.";
	if (isUsed && state == State::Loading)
	{
		title = "Connecting...";
		titleColor = color::ACCENT;
		text = getPhaseMessage(request.getPhase());
		if (text.empty())
			text = "Loading the repos...";
	}
	else if (isUsed && state == State::Failed)
	{
		title = "Can't connect";
		titleColor = color::ERROR;
		text = errorMessage;
	}
	else if (isUsed && hasRepos)
	{
		// A search closes the connection, and what was loaded stays
		if (!isClosedBySearch)
		{
			title = "Connected";
			titleColor = color::STAGED;
		}
		text = "Press A to see its repos.";
	}
	ui::drawText(title, 24.0f, 62.0f, ui::TITLE, titleColor);
	// A long error takes the place of what the search says
	const bool hasSearchText = searchText && row->route != Route::Lan && !(isUsed && state == State::Failed);
	const float end = ui::drawParagraph(text, 24.0f, 86.0f, ui::BODY, color::TEXT, width, hasSearchText ? 3 : 9);
	if (hasSearchText)
		ui::drawParagraph(searchText, 24.0f, std::max(end + 10.0f, 150.0f), ui::SMALL, color::WARNING, width, 5);
}

void App::drawComputerList() const
{
	size_t count = config.computers.size();
	drawBar("Computers", configError.empty() ? std::to_string(count) : "");
	// Nothing is marked while there is no computer to select
	ListView view = computers.getView();
	if (!computers.getSelected())
		view.selected = -1;
	drawList(view, LIST_Y, [this](size_t index, float y) {
		const ComputerRow& row = computers.getRows()[index];
		const auto drawNote = [y](std::string_view text, float x, u32 textColor) {
			ui::drawText(text, x, y + 5.0f, ui::SMALL, textColor);
		};
		switch (row.kind)
		{
		case ComputerRow::Kind::LocalHeader:
			return drawNote("Local network", MARGIN, color::ACCENT);
		case ComputerRow::Kind::TailscaleHeader:
			return drawNote("Tailscale", MARGIN, color::ACCENT);
		case ComputerRow::Kind::Searching:
			return drawNote("Searching...", 2.0f * MARGIN, color::MUTED);
		case ComputerRow::Kind::NothingFound:
			return drawNote(searchError == RequestError::None ? "Nothing found. X searches again"
				: "Could not search. X tries again", 2.0f * MARGIN, color::MUTED);
		case ComputerRow::Kind::Computer:
			break;
		}

		std::string_view note = row.route == Route::Lan ? "Encrypted" : "";
		u32 noteColor = color::MUTED;
		if (row.route == Route::Http)
		{
			note = "Not encrypted";
			noteColor = color::WARNING;
		}
		else if (isInUse(row) && state == State::Loading)
			note = "Connecting...";
		else if (isInUse(row) && state == State::Failed)
		{
			note = "Failed";
			noteColor = color::ERROR;
		}
		else if (isInUse(row) && hasRepos && !isClosedBySearch)
		{
			note = "Connected";
			noteColor = color::STAGED;
		}
		const float noteX = ui::BOTTOM_WIDTH - 2.0f * MARGIN - ui::measureText(note, ui::SMALL);
		ui::drawTextCut(config.computers[row.computer].name, 2.0f * MARGIN, y + 4.0f, ui::BODY, color::TEXT,
			noteX - 3.0f * MARGIN);
		drawNote(note, noteX, noteColor);
	});

	if (!configError.empty())
		drawFooterText("X Retry   Y Pair   START Exit");
	else if (state == State::Loading)
		drawFooterText("A Connect   B Cancel   Y Pair   START Exit");
	else
		drawFooterText("A Connect   X Search   Y Pair   START Exit");
}
