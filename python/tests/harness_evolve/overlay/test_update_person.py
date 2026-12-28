"""What a person could lose in an update, or could be told too late or wrongly (plan §0 rule 12,
§16.2). The way of an update that goes well is in `test_update.py`."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.economics.amounts import Amount
from harness_evolve.overlay.names import BASE, BRANCH, LEFT
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.update import Wish, back, update
from harness_evolve.propose.runs import make_session, submit
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.place import TEXT, Place, a_place, text


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def shows(place: Place, source: Path, release: str | None = None) -> Json:
    return update(place.overlay(), Wish(str(source), place.bench.folder, release))


def test_the_own_overlay_is_never_taken_for_a_release(place: Place) -> None:
    """The help names the own checkout as a source, and it stands on the overlay. Its commits would
    be the release then, and the next real one would take them out of the files again."""
    repo, public = place.repo, place.public
    repo.commit({"docs/δικό-μου.md": "ώρες δουλειάς\n"}, "Δικό μου")
    release = place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    copy = place.bench.folder / "copy"
    repo.git.ask("clone", "-q", str(repo.root), str(copy))
    repo.git.ask("fetch", "-q", str(public.root), "refs/tags/v2:refs/tags/v2")
    for source in (repo.root, copy):
        for name in (None, BRANCH, f"refs/heads/{BRANCH}"):
            asks = partial(shows, place, source, name)
            said = place.refuses("ERR_INVALID_SOURCE_OWN", asks)
            # What can be chosen is named: the releases, and the branch on which nobody works now.
            assert {"v1", "main"} <= set(said.about[1:]) | {"main"}
            assert not {BRANCH, "HEAD"} & set(said.about[1:])
    # Also by its number, which `git log` shows.
    own = partial(shows, place, repo.root, repo.git.commit())
    place.refuses("ERR_INVALID_SOURCE_OWN", own)
    told = shows(place, repo.root, "v2")
    assert (told["to"], [one["title"] for one in told["own"]]) == (release, ["Δικό μου"])


def test_what_stands_in_the_way_is_named_before_the_long_checks(place: Place) -> None:
    repo = place.repo
    # A file that git leaves out, and the release brings one of the same name.
    with (repo.root / ".git/info/exclude").open("a", encoding="utf-8") as left_out:
        left_out.write("*.mine\n")
    repo.put({"docs/list.mine": "του χρήστη\n"})
    place.releases("v2", {"docs/list.mine": "της έκδοσης\n"})
    said = place.refuses("ERR_HUMAN_DRIFT_WAY", place.shows)
    assert said.about == ("docs/list.mine",)
    # The same bytes are nobody's loss.
    repo.put({"docs/list.mine": "της έκδοσης\n"})
    assert "docs/list.mine" in place.shows()["paths"]


def test_a_checkout_that_an_update_cannot_change_is_told_so_at_once(place: Place) -> None:
    repo = place.repo
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    # Git leaves out most of the files here, and they are not "deleted".
    repo.git.ask("sparse-checkout", "set", "--cone", "docs", "scripts")
    said = place.refuses("ERR_INVALID_SPARSE", place.shows)
    assert "sparse-checkout disable" in said.message
    repo.git.ask("sparse-checkout", "disable")
    assert place.shows()["own"] == []

    # A repository of the person inside of this one: nobody can lay out its files for the checks.
    commit = repo.git.commit()
    repo.git.ask("update-index", "--add", "--cacheinfo", f"160000,{commit},vendor/άλλο")
    (repo.root / "vendor/άλλο").mkdir(parents=True)
    repo.git.ask("commit", "-q", "-m", "ένα αποθετήριο μέσα σε αυτό")
    said = place.refuses("ERR_INVALID_RELEASE_FILE", place.shows)
    assert "vendor/άλλο" in said.message


def test_what_was_done_since_an_update_keeps_its_name(place: Place) -> None:
    """It is the only name that leads to that work, however often somebody goes back."""
    repo = place.repo
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    place.updates()
    mine = repo.commit({"docs/ώρες.md": "ώρες δουλειάς\n"}, "Ώρες δουλειάς")
    told = back(place.overlay(), back(place.overlay())["onto"])
    assert [one["title"] for one in told["lost"]] == ["Ώρες δουλειάς"]
    for _ in range(3):
        place.updates()
        told = back(place.overlay(), back(place.overlay())["onto"])
        assert (told["lost"], told["left"]) == ([], None), "there is nothing to keep"
    names = repo.git.line("for-each-ref", "--contains", mine, "--format=%(refname)", LEFT)
    assert names != "", "no name leads to it any more"


def test_after_the_switch_nothing_makes_a_failure_of_it(place: Place) -> None:
    """The files and the branch are the new ones. A folder that nobody can write after that is no
    reason to say that it has not worked."""
    release = place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    told = place.shows()
    state = place.home / "state"

    def tells(step: str) -> None:
        if step == "branch":
            state.chmod(0o500)

    overlay = Overlay(place.repo.root, place.home, place.bench.desk.system, tells)
    try:
        wish = Wish(str(place.public.root), place.bench.folder, onto=told["onto"], to=told["to"])
        done = update(overlay, wish)
    finally:
        state.chmod(0o700)
    assert place.repo.git.commit() == done["commit"]
    said = place.overlay().stands()
    assert (said["base"], said["release"], said["changed"]) == (release, "v2", ())
    place.is_whole(done["commit"])


def test_no_files_change_after_the_checks_when_the_window_is_closed(place: Place) -> None:
    """The checks take hours. Files that change then, with nobody there, are a surprise."""
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    told, before, heard = place.shows(), place.stands(), list[str]()

    # stands in: the stream of a window that somebody has closed while the last check ran
    def tells(step: str) -> None:
        heard.append(step)
        if heard[-2:-1] == ["demo"]:
            raise BrokenPipeError

    overlay = Overlay(place.repo.root, place.home, place.bench.desk.system, tells)
    wish = Wish(str(place.public.root), place.bench.folder, onto=told["onto"], to=told["to"])
    with pytest.raises(BrokenPipeError):
        update(overlay, wish)
    assert (place.stands(), place.folders) == (before, [])


def test_the_way_back_goes_on_when_the_kernel_dies_meanwhile(place: Place) -> None:
    """It answered at first. The new version can be the reason for that too."""
    tip = place.repo.git.commit()
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    place.updates()
    overlay = place.overlay()
    with place.bench.desk.work.lab.stopped():
        told = back(overlay)
        assert [one["code"] for one in told["notes"]] == ["no_kernel"]
        back(place.overlay(), told["onto"])
        place.repo.is_whole(tip, BRANCH, place.home / "state")
    assert place.repo.git.commit(BASE) == tip


def test_an_overlay_that_begins_anew_does_not_go_back_to_the_old_one(place: Place) -> None:
    """Its states are kept below another name: they can be the only way to the work in them."""
    repo = place.repo
    release = place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    old = repo.git.commit()
    place.updates()
    repo.git.ask("switch", "-q", "--detach", release)
    repo.git.ask("branch", "-q", "-D", BRANCH)
    repo.git.ask("switch", "-q", "-c", "mine")
    place.overlay().begin(onto=release)
    place.refuses("ERR_NOT_FOUND_KEPT", lambda: back(place.overlay()))
    assert old in repo.git.line("for-each-ref", "--format=%(objectname)", LEFT).split()


def test_a_release_that_moves_after_it_was_shown_is_shown_again(place: Place) -> None:
    """A branch of the project can get another commit while the person thinks about it."""
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    told = place.shows(release="main")
    place.releases("v3", {TEXT: text(_1="άλλη πρώτη")})
    yes = partial(place.shows, release="main", onto=told["onto"], to=told["to"])
    assert place.refuses("ERR_STALE_RELEASE", yes).about == ("main",)
    assert place.folders == []


def test_a_run_that_works_when_the_checks_end_is_waited_for(place: Place) -> None:
    """The question says that the person can go on working while the checks run. They have taken
    hours, and a run that works in their last moment is no reason to do them again."""
    desk = place.bench.desk
    release = place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    told, before, heard = place.shows(), place.stands(), list[str]()

    def tells(step: str) -> None:
        heard.append(step)
        if step == "checked":
            make_session(desk.system, "the-person")
            ends = utc_text(datetime.now(UTC) + timedelta(hours=1))
            most = Amount.of(0.0, 1000, 0.0)
            submit(desk.system, "the-person", "run-mine", "κάτι δικό μου", most, ["local"], ends)
        if step == "waits":
            assert place.stands() == before, "no file changes below a run"
            desk.owner.call("run.cancel", {"run_id": "run-mine", "reason": "τέλος"})

    overlay = Overlay(place.repo.root, place.home, desk.system, tells)
    wish = Wish(str(place.public.root), place.bench.folder, onto=told["onto"], to=told["to"])
    done = update(overlay, wish)
    assert heard.count("waits") == 1
    place.is_whole(done["commit"])
    assert place.overlay().stands()["base"] == release
