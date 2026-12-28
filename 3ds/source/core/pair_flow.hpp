#pragma once

#include <cstddef>
#include <string>

// How far a pairing has got, as the thread that makes it says it
struct PairingStatus
{
	enum class Stage
	{
		// Looking for a PC, or connecting to one
		Searching,
		ShowingPin,
		Accepted,
		Finishing,
		Done,
		Failed,
	};

	enum class Failure
	{
		None,
		NoWifi,
		// The console could not use the network
		Console,
		// No PC answered the search
		NotFound,
		// The rest are of the connection to the PC
		Refused,
		Timeout,
		Closed,
		Invalid,
		Internal,
	};

	Stage stage = Stage::Searching;
	Failure failure = Failure::None;
	// Of the PC. Anyone can give it until it has accepted.
	std::string name;
	// Only in ShowingPin
	std::string pin;
	// Those that answered the last search
	size_t pcCount = 0;
};

// What the screen of pairing shows, and what each button does there
class PairFlow
{
public:
	enum class View
	{
		Searching,
		Pin,
		// The key can be saved
		Accepted,
		// Saving it replaces the one of a computer
		Replace,
		// The key is saved, and the PC is being told
		Finishing,
		Paired,
		Failed,
	};

	enum class Action
	{
		None,
		TryNextPc,
		Save,
		// The same, over the computer with that name
		Replace,
		Retry,
		Leave,
	};

	PairFlow() = default;
	PairFlow(const PairFlow&) = delete;
	PairFlow& operator=(const PairFlow&) = delete;
	~PairFlow() { reset(); }

	// For a new pairing, and to wipe the PIN when leaving
	void reset();
	// true if what is shown changed: a press on that frame was for what was there before
	bool update(const PairingStatus& status);
	Action press(bool isA, bool isB, bool isX) const;

	// What came of Action::Save or Action::Replace
	void saved();
	void needsReplace() { view = View::Replace; }
	void saveFailed(std::string reason);

	View getView() const { return view; }
	const std::string& getName() const { return name; }
	const std::string& getPin() const { return pin; }
	size_t getPcCount() const { return pcCount; }
	// Whether the key is in config.txt, whatever happens afterwards
	bool isSaved() const { return hasSaved; }
	// Of View::Failed: one of these two
	PairingStatus::Failure getFailure() const { return failure; }
	const std::string& getSaveProblem() const { return saveProblem; }

private:
	void wipePin();

	View view = View::Searching;
	std::string name;
	std::string pin;
	std::string saveProblem;
	size_t pcCount = 0;
	PairingStatus::Failure failure = PairingStatus::Failure::None;
	bool hasSaved = false;
};

// In two halves, which are easier to read and to type: "482 913"
std::string formatPin(const std::string& pin);
