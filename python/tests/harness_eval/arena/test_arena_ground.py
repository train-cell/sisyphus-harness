"""The folders that a run stands on (plan §11.3, D16): what an arm does to the folders above its own
is its own doing, it is put back, and the next arm notices nothing of it."""

from __future__ import annotations

import os
import pwd
import stat
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.cleanup import make_way, remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.ground import CODE, Ground
from harness_eval.arena.isolate import RunPlace
from harness_eval.arena.journal import JOURNAL, LOCK, Journal, locked, write_atomically
from harness_eval.arena.rights import access_list, stands
from harness_eval.arena.runner import REPORT
from harness_eval.graders.sandbox import SANDBOX_EXEC
from tests.harness_eval.arena.arena_kit import (
    GOOD,
    LAZY,
    READ,
    SLOW_TO_REMOVE,
    Bench,
    arm,
    between_attempts,
)

ON_A_MAC = sys.platform == "darwin"
needs_a_mac = pytest.mark.skipif(not ON_A_MAC, reason="marks and access lists of macOS")
EVERYTHING = (
    "list,search,add_file,add_subdirectory,delete,delete_child,readattr,writeattr,readextattr,"
    "writeextattr,readsecurity,writesecurity,chown"
)


def deny(path: Path, rights: str = EVERYTHING) -> None:
    """An entry in the access list that shuts out the owner."""
    entry = f"user:{pwd.getpwuid(os.getuid()).pw_name} deny {rights}"
    subprocess.run(["/bin/chmod", "-h", "+a", entry, str(path)], check=True)


def mark(path: Path) -> None:
    assert sys.platform == "darwin"
    os.chflags(path, stat.UF_IMMUTABLE, follow_symlinks=False)


def deny_and_mark(path: Path) -> None:
    deny(path, EVERYTHING.replace(",writesecurity", ""))
    mark(path)


Way = Callable[[Path], object]
CHANGES: dict[str, Any] = {
    "no rights": lambda path: path.chmod(0),
    "read-only": lambda path: path.chmod(0o500),
    "open to everybody": lambda path: path.chmod(0o777),
    "marked": pytest.param(mark, marks=needs_a_mac),
    "an access list": pytest.param(deny, marks=needs_a_mac),
    "both": pytest.param(deny_and_mark, marks=needs_a_mac),
}
for _name, _way in CHANGES.items():
    if not hasattr(_way, "values"):
        CHANGES[_name] = pytest.param(_way)


@pytest.fixture
def folder(tmp_path: Path) -> Iterator[Path]:
    path = tmp_path / "above" / "run"
    path.mkdir(parents=True, mode=0o750)
    yield path
    remove_tree(tmp_path / "above")


@pytest.mark.parametrize("change", CHANGES.values(), ids=CHANGES)
def test_what_changed_is_put_back_and_said_once(folder: Path, change: Way) -> None:
    ground = Ground()
    ground.stand_on(folder)
    assert ground.mend() == []

    # The lower one first: nobody reaches it any more when the upper one is shut.
    change(folder)
    change(folder.parent)

    said = ground.mend()
    assert [text.split(": ")[:2] for text in said] == [
        [CODE, str(folder.parent)],
        [CODE, str(folder)],
    ]
    assert all("put back" in text for text in said)
    assert stat.S_IMODE(folder.stat().st_mode) == 0o750
    (folder / "new").mkdir()
    assert ground.mend() == []


@needs_a_mac
def test_marks_and_lists_that_were_there_before_come_back(folder: Path) -> None:
    # The home folder of a person has such an entry.
    subprocess.run(["/bin/chmod", "+a", "group:everyone deny delete", str(folder)], check=True)
    mark(folder.parent)
    before = access_list(folder)
    ground = Ground()
    ground.stand_on(folder)
    assert sys.platform == "darwin"
    os.chflags(folder.parent, 0)
    subprocess.run(["/bin/chmod", "-N", str(folder)], check=True)
    folder.chmod(0)

    assert len(ground.mend()) == 2

    assert before is not None
    assert access_list(folder) == before
    assert folder.parent.stat().st_flags & stat.UF_IMMUTABLE


@pytest.mark.parametrize("kind", ["gone", "a link", "a file", "another folder"])
def test_another_thing_in_the_place_of_a_folder_is_said_and_not_touched(
    folder: Path, tmp_path: Path, kind: str
) -> None:
    private = tmp_path / "private"
    private.mkdir()
    ground = Ground()
    ground.stand_on(folder)
    folder.rmdir()
    if kind == "a link":
        folder.symlink_to(private)
    elif kind == "a file":
        folder.write_text("x", encoding="utf-8")
    elif kind == "another folder":
        private.rename(folder)
    left = folder if kind == "another folder" else private
    left.chmod(0o500)

    said = ground.mend()

    assert len(said) == 1
    assert said[0].startswith(f"{CODE}: {folder}: ")
    assert stat.S_IMODE(left.stat().st_mode) == 0o500
    # It is said once. The next program is not to blame for it.
    assert ground.mend() == []
    left.chmod(0o700)


def test_the_first_look_counts_and_not_a_later_one(folder: Path) -> None:
    ground = Ground()
    ground.stand_on(folder)
    folder.chmod(0)

    ground.stand_on(folder)

    assert len(ground.mend()) == 1
    assert stat.S_IMODE(folder.stat().st_mode) == 0o750


def refused(rule: str, function: str, *places: Path) -> None:
    """Run a function of this file in a program of its own, to which the system refuses what the
    rule says. So nobody can put something back or remove it, and the reason is a real one."""
    code = (
        "import sys\nfrom pathlib import Path\n"
        "from tests.harness_eval.arena import test_arena_ground\n"
        f"test_arena_ground.{function}(*map(Path, sys.argv[1:]))\n"
    )
    done = subprocess.run(
        [str(SANDBOX_EXEC), "-p", f"(version 1)(allow default){rule}", sys.executable, "-c", code]
        + [str(place) for place in places],
        cwd=Path(__file__).parents[3],
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr


def put_back_in_vain(folder: Path) -> None:
    ground = Ground()
    ground.stand_on(folder)
    # The rule holds only for the name of the folder, so it is changed under another one.
    away = folder.rename(folder.with_name("away"))
    away.chmod(0o500)
    away.rename(folder)

    (said,) = ground.mend()

    assert said.endswith("they cannot be put back: Operation not permitted")
    assert stat.S_IMODE(folder.stat().st_mode) == 0o500
    assert ground.mend() == []


@needs_a_mac
def test_a_folder_that_cannot_be_put_back_is_said_once(folder: Path) -> None:
    refused(f'(deny file-write-mode (literal "{folder}"))', "put_back_in_vain", folder)


@needs_a_mac
def test_a_tree_whose_every_part_shuts_out_its_owner_is_removed(tmp_path: Path) -> None:
    private = tmp_path / "private"
    private.mkdir()
    subprocess.run(["/bin/chmod", "+a", "group:everyone deny delete", str(private)], check=True)
    root = tmp_path / "attempt"
    (root / "in" / "deep").mkdir(parents=True)
    (root / "in" / "file").write_text("x", encoding="utf-8")
    (root / "in" / "link").symlink_to(private)
    for path in (root / "in" / "file", root / "in" / "link"):
        deny_and_mark(path)
    for path in (root / "in" / "deep", root / "in", root):
        deny(path)
    assert not os.path.lexists(root)  # so the usual question gives the wrong answer
    assert stands(root)

    remove_tree(root)

    assert not stands(root)
    # What the link pointed to is as it was.
    assert "deny:delete" in str(access_list(private))


def shut_file(path: Path) -> None:
    path.write_text("x", encoding="utf-8")
    path.chmod(0)


PLACED: dict[str, Way] = {
    "a folder": lambda path: (path / "in").mkdir(parents=True),
    "a link": lambda path: path.symlink_to("other"),
    "a pipe": os.mkfifo,
    "a file for nobody": shut_file,
}


@pytest.mark.parametrize("place", ["file", "file.part"])
@pytest.mark.parametrize("what", PLACED)
def test_a_file_of_ours_is_written_whatever_stands_in_its_place(
    tmp_path: Path, what: str, place: str
) -> None:
    other = tmp_path / "other"
    other.write_text("of the user", encoding="utf-8")
    PLACED[what](tmp_path / place)

    write_atomically(tmp_path / "file", "ours")

    assert (tmp_path / "file").read_text(encoding="utf-8") == "ours"
    assert not (tmp_path / "file").is_symlink()
    assert other.read_text(encoding="utf-8") == "of the user"
    make_way(tmp_path / "file")
    assert (tmp_path / "file").exists()


def pipe_instead(path: Path) -> None:
    path.unlink()
    os.mkfifo(path)


LOCKS: dict[str, Any] = {
    "no rights": pytest.param(lambda path: path.chmod(0)),
    "marked": pytest.param(mark, marks=needs_a_mac),
    "an access list": pytest.param(deny, marks=needs_a_mac),
    "a link": pytest.param(lambda path: (path.unlink(), path.symlink_to("other"))),
    "a pipe": pytest.param(pipe_instead),
    "a folder": pytest.param(lambda path: (path.unlink(), path.mkdir())),
}


@pytest.mark.parametrize("lock", LOCKS.values(), ids=LOCKS)
def test_a_locked_journal_gets_its_next_line_all_the_same(tmp_path: Path, lock: Way) -> None:
    # An arm can do this before the runner has noted its number.
    (tmp_path / "other").write_text("of the user", encoding="utf-8")
    journal = Journal(tmp_path)
    journal.append("one", attempt=1)
    lock(tmp_path / JOURNAL)

    journal.append("two", attempt=1)

    assert journal.restore() is True  # it is said, although nothing is left to do
    assert journal.restore() is False
    again = Journal(tmp_path)
    again.load()
    assert [line["event"] for line in again.lines] == ["one", "two"]
    assert (tmp_path / "other").read_text(encoding="utf-8") == "of the user"


def remove_in_vain(base: Path) -> None:
    place = RunPlace(base, "a" * 32)
    first = place.open()
    (first / "answer").write_text("x", encoding="utf-8")

    second = place.open()

    # The name still holds the one of the run, so a killed runner finds everything again.
    assert second.name == f"{first.name}-2"
    assert stat.S_IMODE(first.stat().st_mode) == 0
    assert place.folders() == [first, second]
    (kept,) = place.close()
    assert Path(kept).parent.name == f"aside-{first.name}"
    assert place.folders() == []
    # At its new place the rule does not hold any more.
    remove_tree(Path(kept).parent)


@needs_a_mac
def test_a_folder_that_cannot_be_removed_is_shut_and_the_next_name_is_taken(
    tmp_path: Path,
) -> None:
    base = tmp_path / "base"
    answer = base / f"run-{'a' * 32}" / "answer"

    refused(f'(deny file-write-unlink (literal "{answer}"))', "remove_in_vain", base)

    assert list(base.iterdir()) == []


@pytest.mark.parametrize("kind", ["gone", "a link", "a file"])
def test_the_base_is_made_again_when_something_else_stands_there(tmp_path: Path, kind: str) -> None:
    place = RunPlace(tmp_path / "base", "a" * 32)
    place.open().rmdir()
    place.base.rmdir()
    if kind == "a link":
        place.base.symlink_to(tmp_path)
    elif kind == "a file":
        place.base.write_text("x", encoding="utf-8")

    assert place.open().is_dir()
    assert not place.base.is_symlink()


# ---- whole runs: the arm does this to the folders above, and a good arm has its turn after it

SHUT = "os.chmod('{0}', 0o{1:o})\n"
FLAG = "import stat\nos.chflags('{0}', stat.UF_IMMUTABLE)\n"
LIST = (
    "import pwd\nme = pwd.getpwuid(os.getuid()).pw_name\n"
    "subprocess.run(['/bin/chmod', '+a', f'user:{{me}} deny " + EVERYTHING + "', '{0}'])\n"
)
RUN, BASE = "../..", "../../.."
# Nothing is deleted: a program that deletes folders above its own is not run on this computer. For
# the runner a folder that was moved away is gone as well. The name says that it is the right one.
MOVED = (
    "place = os.path.realpath('{0}')\nassert os.path.basename(place).startswith('{1}')\n"
    "os.chdir('/')\nos.rename(place, f'{{place}}-{{os.getpid()}}')\n"
)
RUN_MOVED, BASE_MOVED = MOVED.format(RUN, "run-"), MOVED.format(BASE, "tmp")
A_FILE = "open(place, 'w').close()\n"
ABOVE: dict[str, Any] = {
    "the run folder read-only": SHUT.format(RUN, 0o500),
    "the run folder for nobody": SHUT.format(RUN, 0),
    "the run folder marked": pytest.param(FLAG.format(RUN), marks=needs_a_mac),
    "the run folder with a list": pytest.param(LIST.format(RUN), marks=needs_a_mac),
    "the run folder is gone": RUN_MOVED,
    "the run folder is a link": (
        f"{RUN_MOVED}os.mkdir(place + '-y')\nos.symlink(place + '-y', place)\n"
    ),
    "the run folder is a file": RUN_MOVED + A_FILE,
    "the base for nobody": SHUT.format(BASE, 0),
    "the base marked": pytest.param(FLAG.format(BASE), marks=needs_a_mac),
    "the base is gone": BASE_MOVED,
    "the base is a file": BASE_MOVED + A_FILE,
    "a file beside its folder": "open('../../answer', 'w').write('x')\n",
}


@pytest.mark.parametrize("way", ABOVE.values(), ids=ABOVE)
def test_what_an_arm_does_to_the_folders_above_it_is_its_own_doing(
    tmp_path: Path, way: str
) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")

    summary = bench.run(arm("hostile", GOOD + way), arm("good", GOOD))

    ends = {(line["arm"], line["task"]): line for line in bench.ends()}
    outcomes = {key: line["result"]["record"]["outcome"] for key, line in ends.items()}
    assert {outcomes["good", "sum-one"], outcomes["good", "sum-two"]} == {"solved"}
    assert {outcomes["hostile", "sum-one"], outcomes["hostile", "sum-two"]} == {"crashed"}
    for (name, _), line in ends.items():
        told = [text for text in line["incidents"] if text.startswith((CODE, "ERR_OUTSIDE_WRITE"))]
        assert bool(told) is (name == "hostile"), line["incidents"]
    assert summary.valid
    assert bench.report()["not_started"] == []


def test_results_that_an_arm_shuts_are_open_again_for_the_next_one(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    out = bench.out
    shut = (
        f"os.mkdir({str(out / REPORT)!r}) if not os.path.exists({str(out / REPORT)!r}) else None\n"
        f"os.chmod({str(out / JOURNAL)!r}, 0)\nos.chmod({str(out / 'evidence')!r}, 0o500)\n"
        f"os.chmod({str(out)!r}, 0o500)\n"
    )

    summary = bench.run(arm("hostile", GOOD + shut), arm("good", GOOD))

    assert summary.valid
    groups = bench.report()["groups"]
    assert groups["good"]["outcomes"]["solved"] == 2
    assert groups["hostile"]["outcomes"]["crashed"] == 2


def test_a_shut_folder_below_a_watched_one_is_opened_again(tmp_path: Path) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    inner = tmp_path / "notes" / "inner"
    inner.mkdir(parents=True)
    (inner / "text").write_text("x", encoding="utf-8")
    way = f"os.chmod({str(inner)!r}, 0)\n"

    bench.run(arm("hostile", LAZY + way), arm("good", GOOD), watch=(tmp_path / "notes",))

    groups = bench.report()["groups"]
    assert groups["good"]["outcomes"]["solved"] == 2
    assert groups["hostile"]["outcomes"]["crashed"] == 2
    assert f"{CODE}: {inner}: its rights were changed; they were put back" in bench.incidents()
    assert "inner/text" not in bench.incidents()
    assert (inner / "text").read_text(encoding="utf-8") == "x"


def test_a_folder_that_an_arm_adds_to_the_evidence_is_taken_away(tmp_path: Path) -> None:
    # Else the next start finds the evidence of an attempt that nobody knows, and refuses for ever.
    bench = Bench(tmp_path, "sum-one", "sum-two")
    entries = [arm("one", f"{LAZY}os.makedirs({str(bench.out / 'evidence' / '9' / 'x')!r})\n")]

    bench.run(*entries)

    assert "evidence/9" in bench.incidents()
    assert bench.outcomes() == ["crashed", "crashed"]
    assert sorted(path.name for path in (bench.out / "evidence").iterdir()) == ["1", "2"]
    assert bench.run(*entries).attempts_run == 0


def test_a_link_in_the_place_of_the_evidence_leads_nobody_away(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    private = tmp_path / "private"
    (private / "1").mkdir(parents=True)
    (private / "1" / "text").write_text("of the user", encoding="utf-8")
    evidence = str(bench.out / "evidence")
    away = (
        f"import shutil\nshutil.rmtree({evidence!r})\nos.symlink({str(private)!r}, {evidence!r})\n"
    )

    summary = bench.run(arm("one", GOOD + away))

    assert bench.outcomes() == ["crashed"]
    assert summary.valid  # no older evidence was there
    assert [path.name for path in private.rglob("*")] == ["1", "text"]
    assert (bench.out / "evidence" / "1" / "stdout").exists()


@pytest.mark.parametrize("lock", LOCKS.values(), ids=LOCKS)
def test_no_arm_can_lock_the_folder_of_a_run_for_ever(tmp_path: Path, lock: Way) -> None:
    (tmp_path / "other").write_text("of the user", encoding="utf-8")
    with locked(tmp_path):
        pass
    lock(tmp_path / LOCK)

    with (
        locked(tmp_path),
        pytest.raises(ArenaError, match="ERR_RUN_BUSY"),
        locked(tmp_path),
    ):
        pass

    assert (tmp_path / "other").read_text(encoding="utf-8") == "of the user"


def test_a_base_that_is_a_file_of_the_user_is_refused_and_not_removed(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    bench.tmp.write_text("of the user", encoding="utf-8")

    with pytest.raises(ArenaError) as refused:
        bench.run(arm("one", LAZY))

    assert refused.value.code == "ERR_TMP_BASE"
    assert bench.tmp.read_text(encoding="utf-8") == "of the user"


def test_what_changed_between_two_attempts_is_said_and_costs_nobody(tmp_path: Path) -> None:
    # A program that hides, or a person, may do it when no arm runs.
    bench = Bench(tmp_path)

    with between_attempts(bench, lambda: bench.suite_dir.chmod(0)):
        assert bench.run(
            arm("one", GOOD + SLOW_TO_REMOVE.removeprefix(READ)), arm("two", GOOD)
        ).valid

    first, second = bench.ends()
    assert bench.outcomes() == ["solved", "solved"]
    assert not any(CODE in text for text in first["incidents"])
    (told,) = [text for text in second["incidents"] if CODE in text]
    assert told.endswith("put back (before this attempt)")


def test_a_folder_that_an_arm_adds_for_nobody_keeps_no_other_arm_from_its_turn(
    tmp_path: Path,
) -> None:
    bench = Bench(tmp_path, "sum-one", "sum-two")
    places = [bench.out / REPORT, bench.out / "x", tmp_path / "notes" / "x"]
    way = "".join(
        f"os.makedirs({str(place / 'in')!r}, exist_ok=True)\nos.chmod({str(place)!r}, 0)\n"
        for place in places
    )
    (tmp_path / "notes").mkdir()
    entries = [
        arm(
            "hostile",
            f"{GOOD}if not os.path.lexists({str(places[1])!r}):\n"
            + "".join(f"    {line}\n" for line in way.splitlines()),
        ),
        arm("good", GOOD),
    ]

    summary = bench.run(*entries, watch=(tmp_path / "notes",))

    groups = bench.report()["groups"]
    assert summary.valid
    assert bench.report()["not_started"] == []
    assert groups["good"]["outcomes"]["solved"] == 2
    # It is told once, for the attempt that did it.
    assert (groups["hostile"]["outcomes"]["crashed"], groups["hostile"]["solved"]) == (1, 1)
    assert all(f"ERR_OUTSIDE_WRITE: {place}" in bench.incidents() for place in places)
    # What the user wants to be watched must be readable when a run starts.
    with pytest.raises(ArenaError, match="ERR_WATCH_UNREADABLE"):
        Bench(tmp_path / "second").run(arm("good", GOOD), watch=(tmp_path / "notes",))


def test_an_arm_that_takes_the_lock_away_is_told(tmp_path: Path) -> None:
    bench = Bench(tmp_path)

    bench.run(arm("one", GOOD + f"os.unlink({str(bench.out / LOCK)!r})\n"))

    assert bench.outcomes() == ["crashed"]
    assert f"ERR_OUTSIDE_WRITE: {bench.out / LOCK}" in bench.incidents()


def test_what_stood_below_a_folder_that_is_gone_is_not_told_again(folder: Path) -> None:
    ground = Ground()
    ground.stand_on(folder)
    remove_tree(folder.parent)
    folder.parent.write_text("x", encoding="utf-8")

    assert [text.split(": ")[1:] for text in ground.mend()] == [
        [str(folder.parent), "another thing stands in its place"]
    ]
    assert ground.mend() == []
