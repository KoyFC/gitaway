#pragma once

// What happened with a request that changes something on the PC
enum class WriteOutcome
{
	// The server did it
	Done,
	// The server answered that it did not do it
	Rejected,
	// Nothing of it left the console
	NotSent,
	// It may have been done or not
	Unknown,
};

// isComplete: the whole response arrived. wasSent: some of the request may have left.
inline WriteOutcome getWriteOutcome(bool isComplete, bool wasSent, int status)
{
	if (!isComplete)
		return wasSent ? WriteOutcome::Unknown : WriteOutcome::NotSent;
	if (status >= 200 && status < 300)
		return WriteOutcome::Done;
	// 503 is the limit of the server, which answers before doing anything
	if ((status >= 400 && status < 500) || status == 503)
		return WriteOutcome::Rejected;
	return WriteOutcome::Unknown;
}
