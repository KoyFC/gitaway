#pragma once

#include "http_request.hpp"
#include "request_worker.hpp"

#include <string>

// What is said on screen when something fails

const char* getHttpErrorMessage(HttpError error);
// Null if it is one that says the same with any route
const char* getLanErrorMessage(RequestError error);
const char* getConnectionErrorMessage(RequestError error, bool isTailscale);
std::string getStatusMessage(int status, const std::string& serverMessage, bool isDiff, bool isHistory = false);
// Why a file can't be checked. The status only has the code.
const char* getBlockedText(const std::string& code);
