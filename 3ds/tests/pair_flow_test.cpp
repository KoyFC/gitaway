#include "check.hpp"
#include "pair_flow.hpp"

namespace {

using Stage = PairingStatus::Stage;
using Failure = PairingStatus::Failure;
using View = PairFlow::View;
using Action = PairFlow::Action;

PairingStatus at(Stage stage, const std::string& name = "Desktop", size_t pcCount = 1)
{
	PairingStatus status;
	status.stage = stage;
	status.name = name;
	status.pcCount = pcCount;
	if (stage == Stage::ShowingPin)
		status.pin = "007440";
	return status;
}

// What each button does in the view
bool does(const PairFlow& flow, Action a, Action b, Action x)
{
	return flow.press(true, false, false) == a && flow.press(false, true, false) == b
		&& flow.press(false, false, true) == x && flow.press(false, false, false) == Action::None;
}

void testPairingWithoutProblems()
{
	PairFlow flow;
	CHECK(!flow.update(PairingStatus{}));
	CHECK(does(flow, Action::None, Action::Leave, Action::None));

	CHECK(flow.update(at(Stage::ShowingPin)));
	CHECK(flow.getView() == View::Pin && flow.getPin() == "007440");
	CHECK(!flow.update(at(Stage::ShowingPin)));
	CHECK(does(flow, Action::None, Action::Leave, Action::None));
	// Another PC has its own PIN, which a press on that frame was not for
	CHECK(flow.update(at(Stage::ShowingPin, "Laptop", 2)));
	CHECK(does(flow, Action::None, Action::Leave, Action::TryNextPc));

	CHECK(flow.update(at(Stage::Accepted)));
	CHECK(flow.getView() == View::Accepted && flow.getPin().empty());
	CHECK(does(flow, Action::Save, Action::Leave, Action::None));
	// B wins over A
	CHECK(flow.press(true, true, false) == Action::Leave);

	flow.saved();
	CHECK(flow.getView() == View::Finishing && flow.isSaved());
	// The other thread has not heard of it yet
	CHECK(!flow.update(at(Stage::Accepted)));
	CHECK(flow.getView() == View::Finishing);
	CHECK(does(flow, Action::None, Action::None, Action::None));
	CHECK(!flow.update(at(Stage::Finishing)));

	CHECK(flow.update(at(Stage::Done)));
	CHECK(flow.getView() == View::Paired && flow.getName() == "Desktop");
	CHECK(does(flow, Action::Leave, Action::Leave, Action::None));
	CHECK(!flow.update(PairingStatus{}));
	CHECK(flow.getView() == View::Paired);

	flow.reset();
	CHECK(flow.getView() == View::Searching && flow.getName().empty() && !flow.isSaved());
}

void testReplacing()
{
	PairFlow flow;
	flow.update(at(Stage::Accepted));
	flow.needsReplace();
	CHECK(!flow.update(at(Stage::Accepted)));
	CHECK(flow.getView() == View::Replace);
	CHECK(does(flow, Action::Replace, Action::Leave, Action::None));
	// The PC can leave meanwhile
	PairingStatus failed = at(Stage::Failed, "");
	failed.failure = Failure::Closed;
	CHECK(flow.update(failed));
	CHECK(flow.getView() == View::Failed && flow.getFailure() == Failure::Closed && !flow.isSaved());
	CHECK(does(flow, Action::None, Action::Leave, Action::Retry));
}

void testFailures()
{
	PairFlow flow;
	flow.update(at(Stage::Accepted));
	flow.saveFailed("Full");
	CHECK(flow.getView() == View::Failed && flow.getSaveProblem() == "Full");
	// The connection is dropped afterwards, which says nothing new
	CHECK(!flow.update(PairingStatus{}));
	CHECK(flow.getView() == View::Failed);

	// After saving, it is still known that the key is there
	flow.reset();
	flow.update(at(Stage::Accepted));
	flow.saved();
	PairingStatus failed = at(Stage::Failed, "");
	failed.failure = Failure::Timeout;
	CHECK(flow.update(failed));
	CHECK(flow.getView() == View::Failed && flow.isSaved() && flow.getName() == "Desktop");

	flow.reset();
	flow.update(at(Stage::ShowingPin));
	flow.update(failed);
	CHECK(flow.getPin().empty());

	CHECK(formatPin("007440") == "007 440");
}

} // namespace

void testPairFlow()
{
	testPairingWithoutProblems();
	testReplacing();
	testFailures();
}
