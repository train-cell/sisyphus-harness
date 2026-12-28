"""Where a release comes from, with real repositories and without a kernel (plan §13, §16.2)."""

from __future__ import annotations

import shlex
from pathlib import Path

import pytest
from harness_evolve.overlay.names import BRANCH, COMING, TIP
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.source import Source
from tests.harness_evolve.overlay.overlay_support import Repo

UNDER = f"{COMING}one"


def cloned(repo: Repo, to: Path, *how: str) -> Repo:
    repo.git.ask("clone", "-q", *how, str(repo.root), str(to))
    return Repo(to.resolve())


@pytest.fixture
def public(tmp_path: Path) -> Repo:
    repo = Repo.made(tmp_path / "public", {"a.txt": "άλφα\n"})
    repo.git.ask("tag", "v1")
    return repo


def test_a_borrowed_store_of_objects_starts_no_program(public: Repo, tmp_path: Path) -> None:
    """Git asks it which commits it has, by a command that the settings of the checkout name."""
    own, marker = cloned(public, tmp_path / "own", "--shared"), tmp_path / "started"
    told = f"touch {shlex.quote(str(marker))}; true"
    own.git.ask("config", "core.alternateRefsCommand", told)
    public.commit({"a.txt": "άλφα 2\n"}, "δεύτερη")
    found = Source.at(own.root, str(public.root), tmp_path).fetch(None, UNDER)
    assert found.commit == public.git.commit() == own.git.commit(UNDER)
    assert not marker.exists()
    # The same without our care: this shows that the test looks at the right place.
    own.git.ask("update-ref", "-d", UNDER)
    public.commit({"a.txt": "άλφα 3\n"}, "τρίτη")
    own.git.ask("fetch", "-q", str(public.root))
    assert marker.exists()


def test_the_own_commits_are_no_release(public: Repo, tmp_path: Path) -> None:
    """Not by their branch, not by their number, and not when a checkout stands on them. What the
    project has taken in is one: a tag leads to it, or a branch that was fetched."""
    own = cloned(public, tmp_path / "own")
    own.git.ask("switch", "-q", "-c", BRANCH)
    # Nothing is on it yet, and still the person has to say which release they mean.
    with pytest.raises(Refused, match="ERR_INVALID_SOURCE_OWN"):
        Source.at(own.root, ".", own.root).fetch(None, UNDER)
    first = own.commit({"b.txt": "δικό μου\n"}, "Δικό μου")
    last = own.commit({"b.txt": "δικό μου 2\n"}, "Κι άλλο")
    # A branch that the person has moved to them, and their own fork.
    own.git.ask("branch", "mine", last)
    own.git.ask("update-ref", f"refs/remotes/fork/{BRANCH}", last)
    here = Source.at(own.root, ".", own.root)
    for name in (None, "HEAD", BRANCH, TIP, "mine", f"fork/{BRANCH}", first, last, last[:9]):
        with pytest.raises(Refused, match="ERR_INVALID_SOURCE_OWN") as said:
            here.fetch(name, UNDER, [last, first])
        assert said.value.about[1:] == ("main", "origin/main", "v1")
    assert here.fetch("v1", UNDER, [last, first]).commit == public.git.commit()
    assert here.fetch("origin/main", UNDER, [last, first]).commit == public.git.commit()
    own.git.ask("update-ref", "refs/remotes/origin/main", first)
    assert here.fetch("origin/main", UNDER, [last, first]).commit == first
    assert here.fetch(first, UNDER, [last, first]).commit == first


def test_a_folder_that_has_no_overlay_is_believed(public: Repo, tmp_path: Path) -> None:
    """The person has put a release on the overlay with their own git, so its commits count as own
    ones there. The folder of the project says that they are a release."""
    own = cloned(public, tmp_path / "own")
    last = public.commit({"a.txt": "άλφα 2\n"}, "δεύτερη")
    source = Source.at(own.root, str(public.root), tmp_path)
    assert source.fetch(None, UNDER, [last]).commit == last
    assert source.fetch("main", UNDER, [last]).commit == last
