"""What a person does with their own git between a kill of the switch and the next command, and a
stop that comes while the client of the kernel is there (plan §0 rule 12, §16.2). The kills and the
next command alone are in `test_switch.py`."""

from __future__ import annotations

import signal
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.overlay.journal import Move, Ref
from harness_evolve.overlay.names import BRANCH, TIP
from harness_evolve.overlay.paths import FOLDER
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import look
from harness_evolve.overlay.switch import TAKEN_BACK, Switch
from tests.harness_evolve.overlay.overlay_support import (
    Repo,
    What,
    killed_at,
    link,
    to_overlay,
)
from tests.harness_evolve.overlay.test_switch import CHANGES, OLD, copied, folder, tree
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    prepare_tokens,
    remove_homes,
    start_kernel,
)

# What the person has made on the overlay, in a file that the release changes too.
MINE: dict[str, What] = {"a.txt": "άλφα\nκαι κάτι δικό μου\n", "δικό-μου.md": "δικό μου\n"}
BOTH: dict[str, What] = {"a.txt": "άλφα, δεύτερη έκδοση\nκαι κάτι δικό μου\n"}


@pytest.fixture(scope="module")
def standing(tmp_path_factory: pytest.TempPathFactory) -> tuple[Repo, str, str, str]:
    """On the overlay, while `main` has the release already: the person has fetched it with the own
    git. Gives the release, the overlay of before and the one that comes."""
    repo = Repo.made(tmp_path_factory.mktemp("between") / "repo", OLD)
    repo.git.ask("switch", "-q", "-c", BRANCH)
    old = repo.commit(MINE, "δικά μου")
    repo.git.ask("switch", "-q", "main")
    release = repo.commit(CHANGES, "η έκδοση")
    repo.git.ask("switch", "-q", BRANCH)
    new = repo.beside({**CHANGES, **BOTH}, "Update")
    return repo, release, old, new


def an_update(old: str, new: str) -> Move:
    return Move("update", old, new, (Ref(TIP, old, new),), BRANCH)


@pytest.mark.parametrize("to", ["main", BRANCH])
def test_whoever_goes_to_another_branch_after_a_kill_stays_there(
    standing: tuple[Repo, str, str, str], tmp_path: Path, to: str
) -> None:
    """The files are those of that branch then. The next command moves nothing of them, and the
    checkout does not stand on the overlay with the files of `main`."""
    repo, release, old, new = standing
    ends = set()
    for step in range(1, 100):
        own, state = copied(repo, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        was_killed = killed_at(step, own, state, an_update(old, new))
        own.git.ask("switch", "-q", "--force", to)
        Switch(own.root, state).recover()
        tip = own.git.commit(TIP)
        ends.add(tip)
        stands = release if to == "main" else tip
        own.is_whole(stands, to, state)
        assert own.on_disk() == tree(repo, stands)
        if not was_killed:
            break
    assert step > 12
    assert ends == {old, new}


def test_whoever_leaves_the_branch_in_the_middle_finds_the_old_files(
    standing: tuple[Repo, str, str, str], tmp_path: Path
) -> None:
    """The branch would move below nobody, and the new files would stand on the old commit."""
    repo, _, old, new = standing
    own, state = copied(repo, tmp_path / "own"), folder(tmp_path / "state")

    def tells(now: str) -> None:
        if now == "index":
            own.git.ask("switch", "-q", "--detach")

    with pytest.raises(Refused, match="ERR_STALE_SHOWN"):
        Switch(own.root, state, tells).go(an_update(old, new))
    assert own.git.commit(TIP) == old
    own.git.ask("switch", "-q", BRANCH)
    own.is_whole(old, BRANCH, state)
    assert own.on_disk() == tree(repo, old)


@pytest.fixture
def kernel_home() -> Iterator[Path]:
    home = make_home()
    prepare_tokens(home)
    child = start_kernel(home)
    try:
        yield home
    finally:
        kill_kernel(child)
        remove_homes()


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT, signal.SIGHUP])
def test_a_stop_waits_also_when_a_kernel_is_connected(
    standing: tuple[Repo, str, str, str], tmp_path: Path, kernel_home: Path, number: signal.Signals
) -> None:
    """The client has a thread that reads, and the system gives a stop to whichever thread takes it.
    Every command of the overlay has such a client while it changes the files."""
    repo, _, old, new = standing
    for step in (1, 2, 5, 9):
        own, state = copied(repo, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        wanted = an_update(old, new)
        assert killed_at(step, own, state, wanted, number, kernel=kernel_home)
        own.is_whole(new, BRANCH, state)
        assert own.on_disk() == tree(repo, new)


@pytest.mark.parametrize("to", ["main", "--detach"])
def test_edits_that_became_the_first_commit_come_back_with_the_next_command(
    tmp_path: Path, to: str
) -> None:
    """`overlay begin --with-edits` changes no file, because they are the new ones already. After a
    kill the person puts the old ones there with the own git, and the commit still has the edits."""
    first = Repo.made(tmp_path / "first", OLD)
    old, new = first.git.commit(), first.beside(CHANGES, "Manual changes")
    first.put(CHANGES)
    for step in range(1, 100):
        own, state = copied(first, tmp_path / f"own-{step}"), folder(tmp_path / f"state-{step}")
        was_killed = killed_at(step, own, state, to_overlay(old, new))
        if not was_killed:
            break
        own.git.ask("switch", "-q", "--force", to)
        own.git.ask("clean", "-q", "-f", "-d")
        Switch(own.root, state).recover()
        seen = look(own.root)
        assert (seen.changed, seen.beside) == ((), ()), step
        assert own.git.commit(TIP) == new, step
        assert own.on_disk() == tree(first, seen.commit)
    assert step > 3


@pytest.mark.parametrize("late", ["", "μια γραμμή που ήρθε αργά\n"], ids=["same", "written"])
def test_a_file_that_somebody_saves_between_the_three_steps_stays(
    standing: tuple[Repo, str, str, str], tmp_path: Path, late: str
) -> None:
    """A disk that cannot exchange two names has no file under the first one for a moment. A kill in
    that moment, and somebody saves the file: every later command would end with an error. `late`: a
    program that had the old file open writes into that one, whatever its name is."""
    repo, _, old, new = standing
    own, state = copied(repo, tmp_path / "own"), folder(tmp_path / "state")
    seen: list[Path] = []

    def tells(now: str) -> None:
        if now == "laid out":
            [spare] = [
                one
                for one in (own.root / FOLDER).iterdir()
                if one.is_file() and one.read_bytes() == str(BOTH["a.txt"]).encode()
            ]
            seen.append(spare)
            aside = spare.with_name(spare.name + "-aside")
            (own.root / "a.txt").rename(aside)
            with aside.open("a", encoding="utf-8") as opened:
                opened.write(late)
            raise KeyboardInterrupt

    # stands in: a kill between the first and the second of the three steps
    with pytest.raises(KeyboardInterrupt):
        Switch(own.root, state, tells).go(an_update(old, new))
    assert seen
    own.put({"a.txt": "γραμμένο μετά\n"})
    ended = Switch(own.root, state).recover()
    assert ended is not None
    assert (ended.how, ended.kept) == (TAKEN_BACK, ("a.txt",))
    assert (own.root / "a.txt").read_text(encoding="utf-8") == "γραμμένο μετά\n"
    beside = own.root / "a.txt.before-overlay"
    assert beside.exists() == bool(late)
    if late:
        assert beside.read_text(encoding="utf-8") == str(MINE["a.txt"]) + late
        beside.unlink()
    own.git.ask("checkout", "--", "a.txt")
    own.is_whole(old, BRANCH, state)


def test_what_was_written_into_a_new_file_that_had_gone_aside_stays(
    standing: tuple[Repo, str, str, str], tmp_path: Path
) -> None:
    """A way back has put a new file aside, a program that had it open writes one more line, and the
    way back is killed. The person fetches the new file again and begins a branch of their own. Now
    it stands at its place, and what was put aside is nowhere else."""
    repo, _, old, new = standing
    own, state = copied(repo, tmp_path / "own"), folder(tmp_path / "state")
    path, data = "new/ένα.txt", str(CHANGES["new/ένα.txt"]).encode()
    seen: list[Path] = []

    def tells(now: str) -> None:
        if now == "laid out":
            every = [one for one in (own.root / FOLDER).iterdir() if one.is_file()]
            seen.extend(one for one in every if one.read_bytes() == data)
        if now == f"file {path}":
            # stands in: the state that such a kill leaves
            seen[0].write_bytes(data + "μια γραμμή που ήρθε αργά\n".encode())
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        Switch(own.root, state, tells).go(an_update(old, new))
    assert len(seen) == 1
    own.git.ask("switch", "-q", "-c", "mine")
    ended = Switch(own.root, state).recover()
    assert ended is not None
    assert ended.how == TAKEN_BACK
    beside = own.root / f"{path}.before-overlay"
    assert beside.read_bytes() == data + "μια γραμμή που ήρθε αργά\n".encode()
    assert not (own.root / path).exists()


def test_edits_that_were_there_before_stay_when_everything_goes_back(tmp_path: Path) -> None:
    """No branch has them yet when `begin --with-edits` cannot go on: only the disk does."""
    own, state = Repo.made(tmp_path / "own", OLD), folder(tmp_path / "state")
    old, new = own.git.commit(), own.beside(CHANGES, "Manual changes")
    own.put(CHANGES)
    edits = own.on_disk()

    def tells(now: str) -> None:
        if now == "index":
            own.git.ask("update-ref", TIP, old)

    with pytest.raises(Refused, match="nothing has changed"):
        Switch(own.root, state, tells).go(to_overlay(old, new))
    assert own.on_disk() == edits
    assert (look(own.root).branch, look(own.root).commit) == ("main", old)


def test_an_empty_folder_behind_a_link_stays(tmp_path: Path) -> None:
    """`way` leads to a folder of the person, and becomes a folder of its own. Git knows no empty
    folder, so one that holds nothing goes away, but not one of another place."""
    outside = tmp_path / "outside/empty"
    outside.mkdir(parents=True)
    files: dict[str, What] = {"a.txt": "α\n", "way": link(str(outside.parent))}
    own, state = Repo.made(tmp_path / "own", files), folder(tmp_path / "state")
    own.git.ask("switch", "-q", "-c", BRANCH)
    old = own.git.commit()
    new = own.beside({"a.txt": "α 2\n", "way": None, "way/empty/x.txt": "ξ\n"})
    # A kill before the first file, and then a commit of the person: everything goes back.
    assert killed_at(2, own, state, an_update(old, new))
    own.git.ask("commit", "-q", "--allow-empty", "-m", "δικό μου")
    ended = Switch(own.root, state).recover()
    assert ended is not None
    assert ended.how == TAKEN_BACK
    assert outside.is_dir()
    own.is_whole(own.git.commit(), BRANCH, state)
