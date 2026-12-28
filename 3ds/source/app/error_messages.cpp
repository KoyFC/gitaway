#include "error_messages.hpp"

const char* getHttpErrorMessage(HttpError error)
{
	switch (error)
	{
	case HttpError::Timeout:
		return "The PC was reached, but the response did not arrive in time. Try again in a moment.";
	case HttpError::ConnectionLost:
		return "The PC was reached, but the connection was closed. Check that the gitaway server is running.";
	case HttpError::ResponseTooLarge:
		return "The response is too large for this app (more than 512 KiB).";
	case HttpError::OutOfMemory:
		return "There is not enough memory for the response.";
	default:
		return "The response is not from a gitaway server. Check the port in config.txt.";
	}
}

const char* getLanErrorMessage(RequestError error)
{
	switch (error)
	{
	case RequestError::PcTimeout:
		return "The PC does not answer. Check that it is on, not sleeping, and in the same Wi-Fi.";
	case RequestError::PcRefused:
		return "Can't connect to the PC. Check that the server is running and that its firewall allows the port.";
	case RequestError::LanRejected:
		return "What answered could not show that it has this key, so nothing was sent to it. Pair again with Y "
			"in the list of computers, or check \"key\" in config.txt.";
	default:
		return nullptr;
	}
}

const char* getConnectionErrorMessage(RequestError error, bool isTailscale)
{
	switch (error)
	{
	case RequestError::NoWifi:
		return "There is no Wi-Fi connection. Turn it on, or check it in System Settings.";
	case RequestError::TailscaleUnreachable:
		return "Can't reach Tailscale. Check that this Wi-Fi has Internet access, and that it does not need a "
			"web page to log in.";
	case RequestError::TailscaleNotJoined:
		return "This console is not in your Tailscale network, or it was removed. Add \"tailscale_key\" to "
			"config.txt, as the README explains.";
	case RequestError::PcNotFound:
		return "The PC is not in your Tailscale network, or its rules don't let this console reach it. Check "
			"\"server\" in config.txt.";
	case RequestError::PcTimeout:
		return isTailscale ? "The PC does not answer. Check that it is on, not sleeping, and connected to Tailscale."
			: "The PC does not answer. Check that it is on and in the same Wi-Fi, and that its firewall allows the port.";
	case RequestError::PcRefused:
		return isTailscale ? "The PC is on, but it did not accept the connection. Check \"tailscale serve\" on the PC, "
				"and the port in config.txt."
			: "Can't connect to the PC. Check that the server is running on its Wi-Fi address, and \"server\" in "
				"config.txt.";
	default:
		return "The console could not start the network. Close the app and open it again.";
	}
}

std::string getStatusMessage(int status, const std::string& serverMessage, bool isDiff, bool isHistory)
{
	// There are several things that can be missing, and the server says which one
	if (isHistory && status == 404 && !serverMessage.empty())
		return serverMessage + ".";

	switch (status)
	{
	// The server explains why it refuses
	case 403:
	case 409:
		if (!serverMessage.empty())
			return serverMessage;
		break;
	case 401:
		return "The server rejected the key. Pair again with Y in the list of computers, or check \"key\" in "
			"config.txt.";
	case 404:
		return isDiff ? "The file has no changes any more. Go back to the list."
			: "The repo was not found. Go back and reload the list.";
	case 504:
		return "Git took too long on the PC. Try again in a moment.";
	default:
		break;
	}
	return "The server answered with error " + std::to_string(status)
		+ (serverMessage.empty() ? "." : ": " + serverMessage);
}

const char* getBlockedText(const std::string& code)
{
	if (code == "conflicts")
		return "It has merge conflicts. Solve them on the PC first.";
	if (code == "not-supported")
		return "The console can't commit this kind of change, such as a repo inside this one or a name that is not "
			"UTF-8. Commit it on the PC.";
	if (code == "only-copy")
		return "Git keeps the only copy of this file, which is not on the disk. Restore it on the PC first.";
	if (code == "filtered-file")
		return "It uses a git filter, as Git LFS does. Commit it on the PC.";
	return "It can't be committed from the console. Commit it on the PC.";
}
