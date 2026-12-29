"""What a person could lose in a switch, or could be told wrongly about it (plan §0 rule 12, §16.2).
Every kind of change and a kill at every step are in `test_switch.py`."""

from __future__ import annotations

import json
import os
import signal
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import IO, Any

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay import switch
from harness_evolve.overlay.journal import JOURNAL, Move, Ref
from harness_evolve.overlay.moves import exchange
from harness_evolve.overlay.names import BRANCH, TIP
from harness_evolve.overlay.paths import FOLDER
from harness_evolve.overlay.standing import look
from harness_evolve.overlay.switch import FINISHED, INDEX, Disturbed, Switch
from tests.harness_evolve.overlay.overlay_support import (
    REPO,
    Repo,
    What,
    killed_at,
    killed_words,
    to_overlay,
)
from tests.harness_evolve.overlay.test_switch import CHANGES, OLD, copied, folder, tree

Made = tuple[Repo, Path, str, str]
has_one_case = pytest.mark.skipif(
    not Path(__file__.upper()).exists(), reason="this disk tells `a` from `A`"
)


@pytest.fixture
def at(tmp_path: Path) -> Made:
    repo = Repo.made(tmp_path / "own", OLD)
    return repo, folder(tmp_path / "state"), repo.git.commit(), repo.beside(CHANGES)


def words_of(repo: Repo) -> dict[str, bytes]:
    return {path: data for path, (_, data) in repo.on_disk().items()}


@pytest.mark.parametrize("path", ["a.txt", "gone/deep/b.txt"])
def test_a_program_that_has_a_file_open_loses_no_line(at: Made, path: str) -> None:
    """It writes to the file that it has opened, whatever name that one has meanwhile."""
    repo, state, old, new = at
    opened: list[IO[str]] = []

    def tells(now: str) -> None:
        if now == "laid out":
            opened.append((repo.root / path).open("a", encoding="utf-8"))
        if now == "index":
            opened[0].write("μια γραμμή του χρήστη\n")
            opened[0].close()

    with pytest.raises(Disturbed) as said:
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert said.value.kept == (path,)
    lines = (repo.root / path).read_text(encoding="utf-8").splitlines()
    assert lines[-1] == "μια γραμμή του χρήστη"
    assert (look(repo.root).commit, look(repo.root).changed) == (old, (path,))
    repo.git.ask("checkout", "--", path)
    repo.is_whole(old, "main", state)


def test_a_line_that_comes_after_the_last_look_stands_beside(at: Made) -> None:
    """The branch has moved already, so the new state stays, and the line has a file of its own."""
    repo, state, old, new = at
    opened: list[IO[str]] = []

    def tells(now: str) -> None:
        if now == "laid out":
            opened.append((repo.root / "a.txt").open("a", encoding="utf-8"))
        if now == "branch":
            opened[0].write("πολύ αργά\n")
            opened[0].close()

    Switch(repo.root, state, tells).go(to_overlay(old, new))
    beside = repo.root / "a.txt.before-overlay"
    assert beside.read_text(encoding="utf-8").endswith("πολύ αργά\n")
    beside.unlink()
    repo.is_whole(new, BRANCH, state)


@has_one_case
@pytest.mark.parametrize("text", ["ίδιο\n", "άλλο\n"], ids=["same", "other"])
def test_a_folder_that_is_written_in_other_letters_keeps_what_else_is_in_it(
    tmp_path: Path, text: str
) -> None:
    """`docs` becomes `Docs`, and something that git does not know stands in it, as `.DS_Store` or
    `__pycache__` does. A kill at any step, and the way back too."""
    files: dict[str, What] = {"docs/a.md": "ίδιο\n", "docs/b.md": "β\n", ".gitignore": "*.pyc\n"}
    first = Repo.made(tmp_path / "first", files)
    first.put({"docs/x.pyc": "του υπολογιστή\n"})
    old = first.git.commit()
    index = first.git.ask("ls-files", "--stage", "-z")
    first.git.ask("rm", "-q", "--cached", "docs/a.md", "docs/b.md")
    for name, now in {"Docs/a.md": text, "Docs/b.md": "β\n", "Docs/νέο.md": "νέο\n"}.items():
        blob = first.git.line("hash-object", "-w", "--stdin", given=now.encode())
        first.git.ask("update-index", "--add", "--cacheinfo", f"100644,{blob},{name}")
    new = first.git.line("commit-tree", "-p", old, "-m", "Docs", first.git.line("write-tree"))
    first.git.ask("read-tree", old)
    assert first.git.ask("ls-files", "--stage", "-z") == index

    was = first.on_disk()
    for step in range(1, 100):
        own, state = copied(first, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        was_killed = killed_at(step, own, state, to_overlay(old, new))
        Switch(own.root, state).recover()
        own.is_whole(new, BRANCH, state)
        found = words_of(own)
        assert found.pop("Docs/x.pyc") == "του υπολογιστή\n".encode()
        assert set(found) == {".gitignore", "Docs/a.md", "Docs/b.md", "Docs/νέο.md"}
        assert found["Docs/a.md"] == text.encode()
        if not was_killed:
            break
    assert step > 6

    # When somebody writes meanwhile, everything else is the old one, by its old name.
    own, state = copied(first, tmp_path / "disturbed"), folder(tmp_path / "state")

    def tells(now: str) -> None:
        if now == "index":
            own.put({"docs/b.md": "του χρήστη\n"})

    with pytest.raises(Disturbed) as said:
        Switch(own.root, state, tells).go(to_overlay(old, new))
    assert said.value.kept == ("docs/b.md",)
    assert own.on_disk() == was | {"docs/b.md": ("file", "του χρήστη\n".encode())}
    assert (look(own.root).commit, look(own.root).changed) == (old, ("docs/b.md",))


@pytest.mark.parametrize("late", ["", "μια γραμμή που ήρθε αργά\n"], ids=["same", "written"])
def test_a_file_in_the_place_of_a_folder_stays_and_the_rest_goes_back(at: Made, late: str) -> None:
    """The files of `was-folder` have gone, and somebody saves a file with that name. It stays, so
    the folder cannot come back: every later command ended with "could not be put back" and left
    half of the new files there. `late`: a program had one of the old files open."""
    repo, state, old, new = at
    mine = repo.root / "was-folder"
    with (mine / "d/x.txt").open("a", encoding="utf-8") as opened:

        def tells(now: str) -> None:
            if now == "file was-folder/d/x.txt":
                opened.write(late)
                opened.flush()
                mine.write_text("του χρήστη\n", encoding="utf-8")

        with pytest.raises(Disturbed) as said:
            Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert said.value.kept == ("was-folder", "was-folder/d/x.txt", "was-folder/x.txt")
    here = {path: data.decode("utf-8", "replace") for path, data in words_of(repo).items()}
    assert here.pop("was-folder") == "του χρήστη\n"
    beside = {path for path in here if ".before-overlay" in path}
    assert [here.pop(path) for path in beside] == ([f"ψ\n{late}"] if late else [])
    before = {path: data for path, (_, data) in tree(repo, old).items()}
    assert here == {
        path: data.decode("utf-8", "replace")
        for path, data in before.items()
        if not path.startswith("was-folder")
    }
    assert (look(repo.root).branch, look(repo.root).commit) == ("main", old)
    assert Switch(repo.root, state).recover() is None
    # What is not there any more is in git, and the next command names it.
    assert {"was-folder/d/x.txt", "was-folder/x.txt"} <= set(look(repo.root).changed)


def test_a_save_right_before_a_file_goes_back_keeps_its_place(
    at: Made, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Between the last look at the file and its exchange with the old one."""
    repo, state, old, new = at
    place, seen = repo.root / "a.txt", list[Path]()

    def late(one: Path, other: Path) -> None:
        if one == place and not seen:
            seen.append(one)
            part = place.with_name(".a.txt.swp")
            part.write_text("του χρήστη\n", encoding="utf-8")
            part.replace(place)
        exchange(one, other)

    def tells(now: str) -> None:
        if now == "index":
            # watches: the moment before the exchange, which is the real one
            monkeypatch.setattr(switch, "exchange", late)
            # The branch is there already, so everything goes back.
            repo.git.ask("update-ref", TIP, old)

    with pytest.raises(Disturbed) as said:
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert (said.value.kept, seen) == (("a.txt",), [place])
    was = {path: data for path, (_, data) in tree(repo, old).items()}
    assert words_of(repo) == was | {"a.txt": "του χρήστη\n".encode()}
    assert Switch(repo.root, state).recover() is None


def test_a_link_in_the_place_of_a_folder_stays_and_nothing_is_written_behind_it(
    at: Made, tmp_path: Path
) -> None:
    repo, state, old, new = at
    mine, elsewhere = repo.root / "was-folder", tmp_path / "elsewhere"
    (elsewhere / "d").mkdir(parents=True)

    def tells(now: str) -> None:
        if now == "file was-folder/d/x.txt":
            mine.symlink_to(elsewhere)

    with pytest.raises(Disturbed) as said:
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert said.value.kept == ("was-folder", "was-folder/d/x.txt", "was-folder/x.txt")
    assert mine.is_symlink()
    assert [str(one.relative_to(elsewhere)) for one in elsewhere.rglob("*")] == ["d"]
    assert (look(repo.root).branch, look(repo.root).commit) == ("main", old)
    assert Switch(repo.root, state).recover() is None


def test_a_full_disk_in_a_folder_that_was_a_file_gives_the_file_back(
    at: Made, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`becomes` was a file and becomes a folder with a folder in it."""
    repo, state, old, new = at
    makes = Path.mkdir

    def full(place: Path, *how: object, **more: object) -> None:
        if place.name == "a" and (repo.root / "becomes").is_dir():
            raise OSError(28, "No space left on device", str(place))
        makes(place, *how, **more)  # type: ignore[arg-type]

    # stands in: a disk that is full in this one moment
    monkeypatch.setattr(Path, "mkdir", full)
    with pytest.raises(EvolveFailure, match="No space left") as said:
        Switch(repo.root, state).go(to_overlay(old, new))
    assert said.value.code == "ERR_OVERLAY_FILE"
    monkeypatch.undo()
    repo.is_whole(old, "main", state)
    assert repo.on_disk() == tree(repo, old)


@pytest.mark.parametrize("late", [1, 2, 3])
def test_a_full_disk_at_the_journal_begins_nothing(
    at: Made, monkeypatch: pytest.MonkeyPatch, late: int
) -> None:
    """Also not later, when the next command finds a journal and there is room again."""
    repo, state, old, new = at
    writes, count = os.fsync, 0

    def full(number: int) -> None:
        nonlocal count
        count += 1
        if count == late:
            raise OSError(28, "No space left on device")
        writes(number)

    # stands in: a disk that is full in this one moment
    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(EvolveFailure, match="nothing has changed") as said:
        Switch(repo.root, state).go(to_overlay(old, new))
    assert said.value.code == "ERR_OVERLAY_FILE"
    assert Switch(repo.root, state).recover() is None
    repo.is_whole(old, "main", state)


def test_a_stop_while_the_index_comes_back_does_not_lock_git(at: Made) -> None:
    """The index of the person has the name of the lock of git for a moment."""
    repo, state, old, new = at

    def tells(now: str) -> None:
        if now == "index":
            os.link(repo.root / FOLDER / INDEX, repo.root / ".git/index.lock")
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        Switch(repo.root, state, tells).go(to_overlay(old, new))
    ended = Switch(repo.root, state).recover()
    assert ended is not None
    assert ended.how == FINISHED
    repo.is_whole(new, BRANCH, state)
    assert not (repo.root / ".git/index.lock").exists()


def test_the_lock_of_somebody_elses_git_stays(at: Made) -> None:
    repo, state, old, new = at
    assert killed_at(4, repo, state, to_overlay(old, new))
    lock = repo.root / ".git/index.lock"
    lock.write_bytes(b"")
    ended = Switch(repo.root, state).recover()
    assert ended is not None
    assert lock.exists(), "a git of the person works, or has left it"
    lock.unlink()
    repo.is_whole(old, "main", state)


Said = dict[str, Any]
OUT = ["100644", "0" * 40]


def with_file(told: Said, *file: object) -> Said:
    return {**told, "files": [*told["files"], [*file]]}


def with_ref(told: Said, name: str) -> Said:
    return {**told, "refs": [*told["refs"], {"name": name, "old": told["old"], "new": told["new"]}]}


@pytest.mark.parametrize(
    "breaks",
    [
        lambda told: with_file(told, "../outside.txt", None, OUT),
        lambda told: with_file(told, "/tmp/outside.txt", OUT, None),
        lambda told: with_file(told, ".git/hooks/post-commit", None, OUT),
        lambda told: with_file(told, "x", ["100644", "HEAD"], None),
        lambda told: with_file(told, "x", None, None),
        lambda told: with_ref(told, "refs/heads/main"),
        lambda told: with_ref(told, "refs/harness/x\ndelete refs/heads/main"),
        lambda told: with_ref(told, "refs/harness/../heads/main"),
        lambda told: {**told, "refs": []},
        lambda told: {**told, "head": "main"},
        lambda told: {**told, "new": "main"},
        lambda told: {**told, "old": "main"},
        lambda told: {**told, "refs": [told["refs"][0], {**told["refs"][1], "new": "HEAD~0"}]},
    ],
    ids=[
        *("above", "absolute", "git", "blob", "nothing", "branch", "line", "up"),
        *("no-refs", "head", "commit", "old", "ref"),
    ],
)
def test_a_journal_that_was_changed_is_not_followed(
    at: Made, breaks: Callable[[Said], Said]
) -> None:
    """It is a file like any other, and it says which files are written and which branch moves."""
    repo, state, old, new = at
    assert killed_at(4, repo, state, to_overlay(old, new))
    journal = state / JOURNAL
    journal.write_text(json.dumps(breaks(json.loads(journal.read_text("utf-8")))), "utf-8")
    before, refs = repo.on_disk(), repo.git.line("for-each-ref")
    with pytest.raises(EvolveFailure, match="ERR_RECONCILE_JOURNAL"):
        Switch(repo.root, state).recover()
    assert (repo.on_disk(), repo.git.line("for-each-ref")) == (before, refs)
    assert journal.exists()


def test_two_homes_do_not_change_one_checkout_at_the_same_moment(at: Made, tmp_path: Path) -> None:
    """Each home has a lock of its own, so the checkout needs one too."""
    repo, state, old, new = at
    other, heard = folder(tmp_path / "other"), []

    def tells(now: str) -> None:
        if now == "journal":
            with pytest.raises(EvolveFailure) as said:
                Switch(repo.root, other).go(to_overlay(old, new))
            heard.append(said.value.code)

    Switch(repo.root, state, tells).go(to_overlay(old, new))
    assert heard == ["ERR_BUSY_HOME"]
    assert not (other / JOURNAL).exists()
    repo.is_whole(new, BRANCH, state)


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT, signal.SIGHUP])
def test_a_stop_in_the_middle_leaves_no_mixture(
    at: Made, tmp_path: Path, number: signal.Signals
) -> None:
    """The next command would have to start out of the very files that are half exchanged. A stop
    waits for these seconds, as it does for the one step of a rename."""
    first, _, old, new = at
    for step in range(1, 100):
        own, state = copied(first, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        was_stopped = killed_at(step, own, state, to_overlay(old, new), number)
        own.is_whole(new, BRANCH, state)
        assert own.on_disk() == tree(first, new)
        if not was_stopped:
            break
    assert step > 12


def test_a_window_that_is_closed_in_the_middle_leaves_no_mixture(at: Made) -> None:
    """Then nobody reads any more how far it is, and to say it fails."""
    repo, state, old, new = at
    ours, theirs = os.pipe()
    words = killed_words(0, repo, state, to_overlay(old, new), signal.SIGKILL)
    with subprocess.Popen(words, cwd=REPO / "python", stderr=theirs) as works:
        os.close(theirs)
        said = b""
        while b"laid out" not in said and (piece := os.read(ours, 1)):
            said += piece
        os.close(ours)
        works.wait()
    repo.is_whole(new, BRANCH, state)


def test_what_stands_in_the_way_is_known_before_anything_begins(at: Made) -> None:
    """Something that git leaves out, or an empty folder, stands where the new state has a file."""
    repo, state, old, new = at
    switch = Switch(repo.root, state)
    (repo.root / ".git/info/exclude").write_text("*.mine\nένα.txt\nmade\n", encoding="utf-8")
    assert switch.in_the_way(old, new) == ()
    # The same bytes are nobody's loss, and neither is a file beside the new ones.
    repo.put({"new/ένα.txt": "νέο\n", "new/x.mine": "δικό μου\n"})
    assert switch.in_the_way(old, new) == ()
    repo.put({"new/ένα.txt": "δικό μου\n"})
    assert switch.in_the_way(old, new) == ("new/ένα.txt",)
    (repo.root / "new/ένα.txt").unlink()
    (repo.root / "new/ένα.txt").mkdir()
    assert switch.in_the_way(old, new) == ("new/ένα.txt",)
    (repo.root / "new/ένα.txt").rmdir()
    # And back: `becomes` is a folder now and has to become a file again.
    (repo.root / "new/x.mine").unlink()
    (repo.root / "new").rmdir()
    switch.go(to_overlay(old, new))
    assert switch.in_the_way(new, old) == ()
    repo.put({"becomes/a/x.mine": "δικό μου\n"})
    assert switch.in_the_way(new, old) == ("becomes/a/x.mine",)
    (repo.root / "becomes/a/x.mine").unlink()
    (repo.root / "becomes/empty").mkdir()
    assert switch.in_the_way(new, old) == ("becomes/empty",)
    (repo.root / "becomes/empty").rmdir()
    repo.put({"gone": "ένα αρχείο στη θέση ενός φακέλου\n"})
    assert switch.in_the_way(new, old) == ("gone",)
    before = repo.on_disk()
    with pytest.raises(EvolveFailure, match=r"ERR_HUMAN_DRIFT_WAY.*gone"):
        switch.go(Move("back", new, old, (Ref(TIP, new, old),), BRANCH))
    assert repo.on_disk() == before


def test_the_way_of_the_guide_after_a_kill(at: Made, tmp_path: Path) -> None:
    """The program can be so mixed that it does not start. Then the guide names one command of git
    (docs/guides/OVERLAY.md), and the next `overlay` ends the rest."""
    first, _, old, new = at
    first.git.ask("branch", BRANCH, old)
    first.git.ask("switch", "-q", BRANCH)
    wanted = Move("update", old, new, (Ref(TIP, old, new),), BRANCH)
    ends = set()
    for step in range(1, 100):
        own, state = copied(first, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        was_killed = killed_at(step, own, state, wanted)
        own.git.ask("switch", "-q", "--force", BRANCH)
        Switch(own.root, state).recover()
        now = own.git.commit()
        ends.add(now)
        own.is_whole(now, BRANCH, state)
        assert own.on_disk() == tree(first, now)
        if not was_killed:
            break
    assert step > 12
    assert ends <= {old, new}


@pytest.mark.parametrize("path", [".git/hooks/post-checkout", f"{FOLDER}/0", f"{FOLDER.upper()}/0"])
def test_a_state_with_a_name_that_leads_somewhere_else_does_not_begin(at: Made, path: str) -> None:
    """Whoever makes objects by hand can put any name into a tree."""
    repo, state, old, _ = at
    way = path.split("/")
    blob = repo.git.line("hash-object", "-w", "--stdin", given=b"#!/bin/sh\n")
    line = f"100755 blob {blob}\t{way[-1]}\n"
    for name in reversed(way[:-1]):
        line = f"040000 tree {repo.git.line('mktree', given=line.encode())}\t{name}\n"
    there = repo.git.ask("ls-tree", old)
    made = repo.git.line("mktree", given=there + line.encode())
    new = repo.git.line("commit-tree", "-p", old, "-m", "κακό", made)
    with pytest.raises(EvolveFailure, match="ERR_INVALID_RELEASE_FILE"):
        Switch(repo.root, state).go(to_overlay(old, new))
    repo.is_whole(old, "main", state)
