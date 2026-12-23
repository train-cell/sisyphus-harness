"""The journal (plan §11.3, H11): a line that was changed, removed, added or cut is always noticed,
and two runners never write into one folder."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import HEAD, JOURNAL, Journal, locked


def written(out: Path, count: int = 4) -> Journal:
    journal = Journal(out)
    for number in range(1, count + 1):
        journal.append("start", attempt=number, task="άθροισμα", note="line\u2028separator")
    return journal


def loaded(out: Path) -> Journal:
    journal = Journal(out)
    journal.load()
    return journal


def refusal(out: Path) -> str:
    before = {path: path.read_bytes() for path in out.iterdir()}
    with pytest.raises(ArenaError) as refused:
        loaded(out)
    assert {path: path.read_bytes() for path in out.iterdir()} == before
    return refused.value.code


def test_what_was_written_is_read_back(tmp_path: Path) -> None:
    journal = written(tmp_path)

    again = loaded(tmp_path)

    assert again.lines == journal.lines
    assert again.head == journal.head
    # A line separator inside a text ends no line (it does for str.splitlines).
    assert again.lines[0]["note"] == "line\u2028separator"
    assert len((tmp_path / JOURNAL).read_bytes().split(b"\n")) == 5


def test_a_folder_without_a_journal_gives_an_empty_one(tmp_path: Path) -> None:
    assert loaded(tmp_path).lines == []


Change = Callable[[list[bytes]], list[bytes]]
CHANGES: dict[str, Change] = {
    "a changed word": lambda lines: [lines[0].replace(b"start", b"stare"), *lines[1:]],
    "a removed line": lambda lines: [lines[0], *lines[2:]],
    "a doubled line": lambda lines: [lines[0], lines[1], *lines[1:]],
    "two lines in another order": lambda lines: [lines[0], lines[2], lines[1], lines[3]],
    "the first line removed": lambda lines: lines[1:],
    "the last line removed": lambda lines: lines[:-1],
    "the last line changed": lambda lines: [*lines[:-1], lines[-1].replace(b"start", b"stare")],
    "everything removed": lambda lines: [],
    "a line of its own added": lambda lines: [*lines, b'{"event": "end", "prev": "00"}'],
}


@pytest.mark.parametrize("name", CHANGES)
def test_every_change_of_the_journal_is_noticed(tmp_path: Path, name: str) -> None:
    written(tmp_path)
    path = tmp_path / JOURNAL
    lines = CHANGES[name](path.read_bytes().split(b"\n")[:-1])
    path.write_bytes(b"".join(line + b"\n" for line in lines))

    assert refusal(tmp_path) == "ERR_JOURNAL_CHANGED"


@pytest.mark.parametrize("head", [None, b"", b"{}", b'{"lines": 99, "sha256": "00"}', b"[1]"])
def test_a_missing_or_wrong_head_is_noticed(tmp_path: Path, head: bytes | None) -> None:
    written(tmp_path)
    (tmp_path / HEAD).unlink()
    if head is not None:
        (tmp_path / HEAD).write_bytes(head)

    assert refusal(tmp_path) == "ERR_JOURNAL_CHANGED"


def test_a_line_that_is_no_json_object_is_refused(tmp_path: Path) -> None:
    written(tmp_path)
    with (tmp_path / JOURNAL).open("ab") as handle:
        handle.write(b"not json\n")
    assert refusal(tmp_path) == "ERR_JOURNAL_CORRUPT"


def test_a_line_that_is_a_list_is_refused(tmp_path: Path) -> None:
    (tmp_path / JOURNAL).write_bytes(b"[]\n")
    assert refusal(tmp_path) == "ERR_JOURNAL_CORRUPT"


def test_a_line_that_was_only_half_written_is_cut_off_and_the_rest_goes_on(tmp_path: Path) -> None:
    # This is what a kill in the middle of a write leaves.
    written(tmp_path)
    path = tmp_path / JOURNAL
    whole = path.read_bytes()
    path.write_bytes(whole + '{"event": "end", "task": "άθρ'.encode()[:-1])

    journal = loaded(tmp_path)

    assert path.read_bytes() == whole
    journal.append("end", attempt=4)
    assert [line["event"] for line in loaded(tmp_path).lines][-2:] == ["start", "end"]


def test_a_kill_between_a_line_and_its_head_loses_nothing(tmp_path: Path) -> None:
    written(tmp_path, 3)
    old = (tmp_path / HEAD).read_bytes()
    journal = loaded(tmp_path)
    journal.append("end", attempt=3)
    (tmp_path / HEAD).write_bytes(old)

    assert len(loaded(tmp_path).lines) == 4


def test_a_change_while_the_runner_works_is_noticed_and_undone(tmp_path: Path) -> None:
    journal = written(tmp_path)
    good = (tmp_path / JOURNAL).read_bytes()
    assert journal.restore() is False

    for spoil in (
        lambda: (tmp_path / JOURNAL).write_bytes(good.replace(b"start", b"stare")),
        lambda: (tmp_path / JOURNAL).unlink(),
        lambda: (tmp_path / HEAD).write_text(json.dumps({"lines": 1, "sha256": "0"})),
        lambda: (tmp_path / JOURNAL).write_bytes(good[:-20]),
    ):
        spoil()
        assert journal.restore() is True
        assert (tmp_path / JOURNAL).read_bytes() == good
        assert loaded(tmp_path).lines == journal.lines


def test_a_link_in_the_place_of_the_journal_is_replaced_and_not_written_through(
    tmp_path: Path,
) -> None:
    out = tmp_path / "out"
    out.mkdir()
    journal = written(out)
    victim = tmp_path / "victim.txt"
    victim.write_text("of somebody else", encoding="utf-8")
    (out / JOURNAL).unlink()
    (out / JOURNAL).symlink_to(victim)

    assert journal.restore() is True

    assert not (out / JOURNAL).is_symlink()
    assert victim.read_text(encoding="utf-8") == "of somebody else"


@pytest.mark.parametrize("instead", ["nothing", "a file", "a link"])
def test_a_folder_that_was_removed_or_replaced_gets_its_journal_back(
    tmp_path: Path, instead: str
) -> None:
    out, other = tmp_path / "out", tmp_path / "other"
    out.mkdir()
    other.mkdir()
    journal = written(out)
    shutil.rmtree(out)
    if instead == "a file":
        out.write_text("x", encoding="utf-8")
    elif instead == "a link":
        out.symlink_to(other)

    assert journal.restore() is True

    assert not out.is_symlink()
    assert loaded(out).lines == journal.lines
    assert list(other.iterdir()) == []


def test_a_second_runner_in_the_same_folder_is_refused(tmp_path: Path) -> None:
    code = (
        "import sys\nfrom pathlib import Path\nfrom harness_eval.arena.journal import locked\n"
        "with locked(Path(sys.argv[1])):\n    print('in', flush=True)\n    sys.stdin.read()\n"
    )
    first = subprocess.Popen(
        [sys.executable, "-c", code, str(tmp_path)], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )
    assert first.stdout is not None
    try:
        assert first.stdout.readline() == b"in\n"
        with pytest.raises(ArenaError, match="ERR_RUN_BUSY"), locked(tmp_path):
            pass
    finally:
        first.kill()
        first.wait()
    # A runner that was killed keeps nobody out.
    with locked(tmp_path):
        pass
