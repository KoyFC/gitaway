#include "check.hpp"
#include "conventional_commit.hpp"

#include <algorithm>
#include <cmath>
#include <string>

namespace {

// "prefix|type|scope|!|rest", or "-"
std::string parse(std::string_view title)
{
	const auto commit = parseConventionalCommit(title);
	if (!commit)
		return "-";
	return std::string(commit->prefix) + "|" + std::string(commit->type) + "|" + std::string(commit->scope) + "|"
		+ (commit->isBreaking ? "!" : "") + "|" + std::string(commit->rest);
}

double getLuminance(uint32_t color)
{
	double sum = 0.0;
	const double weights[] = {0.2126, 0.7152, 0.0722};
	for (int i = 0; i < 3; i++)
	{
		const double part = ((color >> (16 - 8 * i)) & 0xFF) / 255.0;
		sum += weights[i] * (part <= 0.04045 ? part / 12.92 : std::pow((part + 0.055) / 1.055, 2.4));
	}
	return sum;
}

} // namespace

void testConventionalCommit()
{
	CHECK(parse("feat: x") == "|feat|||x");
	CHECK(parse("feat(ui): x") == "|feat|ui||x");
	CHECK(parse("feat!: x") == "|feat||!|x");
	CHECK(parse("Feat(ui)!: x") == "|Feat|ui|!|x");
	CHECK(parse("fixup! feat: x") == "fixup! |feat|||x");
	CHECK(parse("squash! amend! fix: x") == "squash! amend! |fix|||x");
	CHECK(parse("fixup!: x") == "|fixup||!|x");
	CHECK(parse("Revert \"feat: x\"") == "Revert \"|feat|||x\"");
	CHECK(parse("Reapply feat: x") == "Reapply |feat|||x");
	CHECK(parse("Merge fix: x") == "Merge |fix|||x");
	CHECK(parse("Revert: x") == "|Revert|||x");
	CHECK(parse("feat:x") == "|feat|||x");
	CHECK(parse("  feat:   x") == "|feat|||x");
	CHECK(parse("wat: x") == "|wat|||x");
	CHECK(parse("feat(a)(b): x") == "|feat|a)(b||x");
	CHECK(parse("feat(año ✓): x") == "|feat|año ✓||x");
	CHECK(parse("feat:") == "|feat|||");

	std::string longTitle;
	for (int i = 0; i < 1000; i++)
		longTitle += "fixup! ";
	CHECK(parse(longTitle + "feat: x") == "-");

	CHECK(parse("Merge branch 'a'") == "-");
	CHECK(parse("http://x") == "-");
	CHECK(parse("see: //x") == "|see|||//x");
	CHECK(parse("feat : x") == "-");
	CHECK(parse("feat(): x") == "-");
	CHECK(parse("feat(ui) x") == "-");
	CHECK(parse(": x") == "-");
	CHECK(parse("") == "-");
	CHECK(parse("año: x") == "-");

	CHECK(getBadgeColors("feat") && getBadgeColors("FIX")->background == 0xCD1831);
	CHECK(!getBadgeColors("wat") && !getBadgeColors("") && !getBadgeColors("fea") && !getBadgeColors("feats"));

	for (const char* type : {"feat", "fix", "docs", "build", "refactor", "test", "release", "chore", "revert", "style",
			 "security", "perf", "deps", "infra", "ui"})
	{
		const BadgeColors colors = *getBadgeColors(type);
		const double a = getLuminance(colors.background) + 0.05;
		const double b = getLuminance(colors.text) + 0.05;
		CHECK(std::max(a, b) / std::min(a, b) >= 4.5);
	}
}
