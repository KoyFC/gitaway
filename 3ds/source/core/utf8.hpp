#pragma once

#include <cstdint>
#include <string>

constexpr uint32_t REPLACEMENT_CHARACTER = 0xFFFD;

// Reads the character at p and moves p after it. Invalid bytes are read one by
// one as the replacement character. p must be before end.
uint32_t decodeUtf8(const char*& p, const char* end);

void appendUtf8(std::string& out, uint32_t character);
