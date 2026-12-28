"""An update in a small repository without a kernel: what is said when something goes wrong beside
it (plan §16.2). The way of a whole update is in `test_update.py`, with the kernel and the demo.

stands in: the scripts and the `node` of the release, which here only end well. Git and the files
are real."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.overlay import Overlay
from harness_evolve.overlay.names import BASE, BRANCH
from harness_evolve.overlay.paths import FOLDER
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.switch import Switch
from harness_evolve.overlay.update import Wish, update
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, What, killed_at, link, program
from tests.harness_evolve.overlay.test_switch import folder
from tests.harness_evolve.overlay.test_switch_between import an_update

FIRST: dict[str, What] = {
    "policy/ring0.toml": 'paths = ["policy/**"]\n',
    "scripts/setup.sh": program("true\n"),
    "scripts/check.sh": program("true\n"),
    ".venv/bin/node": link("/usr/bin/true"),
    "a.txt": "άλφα\n",
}


@pytest.fixture
def two(tmp_path: Path) -> tuple[Repo, Repo]:
    """The project with a release v2, and the checkout of a person on the overlay."""
    public = Repo.made(tmp_path / "public", FIRST)
    public.git.ask("tag", "v1")
    public.git.ask("clone", "-q", str(public.root), str(tmp_path / "own"))
    own = Repo((tmp_path / "own").resolve())
    own.git.ask("update-ref", BASE, own.git.commit())
    own.git.ask("switch", "-q", "-c", BRANCH)
    public.commit({"a.txt": "άλφα 2\n", "b.txt": "βήτα\n"}, "Release v2")
    return public, own


def said_yes(overlay: Overlay, public: Repo) -> Json:
    below = public.root.parent
    told = update(overlay, Wish(str(public.root), below))
    return update(overlay, Wish(str(public.root), below, onto=told["onto"], to=told["to"]))


def test_a_folder_that_cannot_go_does_not_hide_the_reason(
    two: tuple[Repo, Repo], tmp_path: Path
) -> None:
    """The person has written a file while the checks ran, and reads that. The folder of the update
    is cleared away by the next one."""
    public, own = two
    updates = folder(tmp_path / "home") / "updates"

    def tells(step: str) -> None:
        if step == "checked":
            own.put({"a.txt": "δικό μου\n"})
            updates.chmod(0o500)

    try:
        with pytest.raises(Refused) as said:
            said_yes(Overlay(own.root, tmp_path / "home", None, tells), public)
        # As long as nobody can clear it away, the next one says which folder it is.
        with pytest.raises(Refused, match="ERR_OVERLAY_FILE") as next_one:
            said_yes(Overlay(own.root, tmp_path / "home", None), public)
    finally:
        updates.chmod(0o700)
    assert (said.value.code, said.value.about) == ("ERR_HUMAN_DRIFT_OPEN", ("a.txt",))
    [left] = updates.iterdir()
    assert next_one.value.about[0] == str(left)
    own.git.ask("checkout", "--", "a.txt")
    said_yes(Overlay(own.root, tmp_path / "home", None), public)
    own.is_whole(own.git.commit(), BRANCH, tmp_path / "home/state")
    assert list(updates.iterdir()) == []


def test_a_disk_that_does_not_take_the_new_version_is_named(
    two: tuple[Repo, Repo], tmp_path: Path
) -> None:
    """A full one, most of all: the new version and what is built of it need some gigabytes. The
    person reads which folder it was, and that nothing here has changed."""
    public, own = two
    home = folder(tmp_path / "home")

    def tells(step: str) -> None:
        if step == "lay out":
            [trial] = (home / "updates").iterdir()
            trial.chmod(0o500)

    with pytest.raises(Refused, match="nothing has changed") as said:
        said_yes(Overlay(own.root, home, None, tells), public)
    assert (said.value.code, said.value.about[1]) == ("ERR_OVERLAY_FILE", "Permission denied")
    assert said.value.about[0].startswith(str(home / "updates"))
    assert list((home / "updates").iterdir()) == []
    own.is_whole(own.git.commit(), BRANCH, home / "state")


def test_a_change_that_another_home_has_left_is_named_and_not_called_the_persons_work(
    two: tuple[Repo, Repo], tmp_path: Path
) -> None:
    """Half of the files are new ones then. Whoever reads "not committed yet" would commit them."""
    _, own = two
    old = own.git.commit()
    new = own.beside({"a.txt": "άλφα 2\n", "b.txt": "βήτα\n"})
    first, other = folder(tmp_path / "home"), folder(tmp_path / "other")
    # After the first of the two files.
    assert killed_at(3, own, folder(first / "state"), an_update(old, new))
    overlay = Overlay(own.root, other, None)
    for act in (overlay.stands, lambda: overlay.drop("cand-x")):
        with pytest.raises(Refused) as said:
            act()
        assert (said.value.code, said.value.about) == ("ERR_RECONCILE_SWITCH", (FOLDER,))
    assert Overlay(own.root, first, None).stands()["ended"] == {
        "kind": "update", "how": "finished", "kept": (),
    }  # fmt: skip
    own.is_whole(new, BRANCH, first / "state")
    assert overlay.stands()["changed"] == ()


def test_a_change_that_another_home_makes_now_is_not_called_stopped(
    two: tuple[Repo, Repo], tmp_path: Path
) -> None:
    _, own = two
    old, new = own.git.commit(), own.beside({"a.txt": "άλφα 2\n"})
    other, heard = Overlay(own.root, folder(tmp_path / "other"), None), list[str]()

    def tells(step: str) -> None:
        if step == "laid out":
            with pytest.raises(Refused) as said:
                other.stands()
            heard.append(said.value.code)

    Switch(own.root, folder(tmp_path / "state"), tells).go(an_update(old, new))
    assert heard == ["ERR_BUSY_HOME"]
