#include "pair_flow.hpp"

#include <mbedtls/platform_util.h>

#include <utility>

void PairFlow::reset()
{
	wipePin();
	view = View::Searching;
	name.clear();
	saveProblem.clear();
	pcCount = 0;
	failure = PairingStatus::Failure::None;
	hasSaved = false;
}

bool PairFlow::update(const PairingStatus& status)
{
	// Those are the end, whatever the other thread says afterwards
	if (view == View::Paired || view == View::Failed)
		return false;

	View next = view;
	switch (status.stage)
	{
	case PairingStatus::Stage::Searching:
		next = View::Searching;
		break;
	case PairingStatus::Stage::ShowingPin:
		next = View::Pin;
		break;
	case PairingStatus::Stage::Accepted:
		// It goes on saying so while the user is asked about the name, and until it hears that the key is saved
		if (view != View::Replace && !hasSaved)
			next = View::Accepted;
		break;
	case PairingStatus::Stage::Finishing:
		next = View::Finishing;
		break;
	case PairingStatus::Stage::Done:
		next = View::Paired;
		break;
	case PairingStatus::Stage::Failed:
		next = View::Failed;
		failure = status.failure;
		break;
	}

	bool isChanged = next != view;
	view = next;
	// At the end, what was there is kept, to say it
	if (view != View::Paired && view != View::Failed)
	{
		isChanged = isChanged || name != status.name || pin != status.pin || pcCount != status.pcCount;
		name = status.name;
		pcCount = status.pcCount;
	}
	wipePin();
	pin = view == View::Pin ? status.pin : "";
	return isChanged;
}

PairFlow::Action PairFlow::press(bool isA, bool isB, bool isX) const
{
	switch (view)
	{
	case View::Searching:
		return isB ? Action::Leave : Action::None;
	case View::Pin:
		if (isB)
			return Action::Leave;
		return isX && pcCount > 1 ? Action::TryNextPc : Action::None;
	case View::Accepted:
		if (isB)
			return Action::Leave;
		return isA ? Action::Save : Action::None;
	case View::Replace:
		if (isB)
			return Action::Leave;
		return isA ? Action::Replace : Action::None;
	// Leaving now would not say if the PC got it
	case View::Finishing:
		return Action::None;
	case View::Paired:
		return isA || isB ? Action::Leave : Action::None;
	case View::Failed:
		if (isB)
			return Action::Leave;
		return isX ? Action::Retry : Action::None;
	}
	return Action::None;
}

void PairFlow::saved()
{
	hasSaved = true;
	view = View::Finishing;
}

void PairFlow::saveFailed(std::string reason)
{
	saveProblem = std::move(reason);
	view = View::Failed;
}

void PairFlow::wipePin()
{
	mbedtls_platform_zeroize(pin.data(), pin.size());
	pin.clear();
}

std::string formatPin(const std::string& pin)
{
	const size_t half = pin.size() / 2;
	return pin.substr(0, half) + " " + pin.substr(half);
}
