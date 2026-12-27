#include "check.hpp"
#include "config.hpp"
#include "kept_repos.hpp"

namespace {

Config read(std::string_view text)
{
	Config config;
	CHECK(!parseConfig(text, config));
	return config;
}

} // namespace

void testKeptRepos()
{
	const Config config = read("computer=Desktop\nkey=one\nserver=100.64.0.1\n"
		"computer=Laptop\nkey=two\nserver=100.64.0.2");
	// The same path on both, so the same id
	const RepoRef desktop = {config.computers[0].key, "90fbbc34e82a"};
	const RepoRef laptop = {config.computers[1].key, "90fbbc34e82a"};

	KeptRepos kept;
	CHECK(!kept.hasUnsent());
	CHECK(kept.getDraft(desktop).empty() && kept.getUnresolved(desktop).empty());

	const ChangedFile file = {"a.txt", "", FileState::Modified, "v1", std::nullopt};
	kept.getSelection(desktop).toggle(file);
	CHECK(!kept.findSelection(desktop).isChecked(file));
	CHECK(kept.findSelection(laptop).isChecked(file));

	kept.setDraft(desktop, "From the desktop");
	CHECK(kept.getDraft(desktop) == "From the desktop");
	CHECK(kept.getDraft(laptop).empty());
	CHECK(kept.hasUnsent());

	kept.setUnresolved(laptop, "0123");
	CHECK(kept.getUnresolved(laptop) == "0123");
	CHECK(kept.getUnresolved(desktop).empty());

	// A commit on one leaves the other as it was
	kept.setDraft(laptop, "From the laptop");
	kept.forgetCommit(laptop);
	CHECK(kept.getUnresolved(laptop).empty() && kept.getDraft(laptop).empty());
	CHECK(kept.getDraft(desktop) == "From the desktop");
	kept.setUnresolved(desktop, "4567");
	kept.forgetUnresolved(desktop);
	CHECK(kept.getUnresolved(desktop).empty() && !kept.getDraft(desktop).empty());

	// Read again in another order, with other names and addresses
	const Config changed = read("computer=Old laptop\nkey=two\nserver=100.64.0.9\n"
		"computer=Tower\nkey=one\nserver=192.168.1.2\nallow_http=yes");
	CHECK(kept.getDraft({changed.computers[1].key, "90fbbc34e82a"}) == "From the desktop");
	CHECK(kept.getDraft({changed.computers[0].key, "90fbbc34e82a"}).empty());

	// What has been loaded from a computer is only good for the same server and key
	const Computer& computer = config.computers[0];
	Computer other = computer;
	other.name = "Tower";
	CHECK(isSameServer(computer, other));
	other.port++;
	CHECK(!isSameServer(computer, other));
	other = computer;
	other.address++;
	CHECK(!isSameServer(computer, other));
	other = computer;
	other.key = "two";
	CHECK(!isSameServer(computer, other));
}
