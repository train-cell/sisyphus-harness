"""What an update has left in its own folder, and what of it goes away: only what is proven to be
ours (docs/HANDOFF.md, the incident of 2026-12-23).

Which folder and which note is ours is asked without ending or deleting anything. No test gives a
wrong name to the code that ends programs: on the day on which that code is broken, such a test
would end programs of the person at whose computer it runs."""

from __future__ import annotations

import json
import secrets
import subprocess
from pathlib import Path

import pytest
from harness_eval.arena.processes import Identity
from harness_evolve.overlay.checks import (
    HOME,
    LOGS,
    PROGRAM,
    UPDATES,
    Trial,
    clear,
    left_by_updates,
    recorded,
)
from harness_evolve.overlay.refusals import Refused

MARK = f"update-{secrets.token_hex(16)}"
NOTE = {"mark": MARK, "group": 4711, "started": 1_700_000_000, "boot": "A-B"}


def test_only_folders_of_an_update_are_ours(tmp_path: Path) -> None:
    """The folder can be a link to a larger disk, on which a person has other things."""
    disk, home = tmp_path / "a larger disk", tmp_path / "home"
    (disk / "άλμπουμ").mkdir(parents=True)
    (disk / "γράμμα.txt").write_text("ένα γράμμα\n", encoding="utf-8")
    home.mkdir()
    (home / UPDATES).symlink_to(disk)
    old = Trial.new(home)
    # Names that are nearly like ours, and a link that has one.
    for name in ("20261225T101010Z", "20261225T101010Z-01234567", f"{old.name}-2", f"x{old.name}"):
        (disk / name).mkdir()
    (disk / "20261225T101010Z-0123456701234567").symlink_to(disk / "άλμπουμ")
    (disk / "20261225T101010Z-89abcdef89abcdef").write_text("ένα αρχείο\n", encoding="utf-8")
    assert left_by_updates(home) == [home / UPDATES / old.name]
    assert left_by_updates(tmp_path / "nobody") == []


@pytest.mark.parametrize(
    "breaks",
    [
        {"mark": ""},
        {"mark": "e"},
        {"mark": MARK[:-1]},
        {"mark": f"{MARK}\n"},
        {"mark": MARK.removeprefix("update-")},
        {"mark": None},
        {"group": 0},
        {"group": 1},
        {"group": -1},
        {"group": True},
        {"group": "4711"},
        {"started": "today"},
    ],
    # The mark is another one in each run. With it in its name a test would be a new one each
    # time, and the judge of a change of the program would miss the old one.
    ids=[
        *["no mark", "one letter", "a letter less", "one more line", "no update", "mark is null"],
        *[
            "group 0",
            "group 1",
            "group below",
            "group is a yes",
            "group is text",
            "started is text",
        ],
    ],
)
def test_a_damaged_note_names_nobody(tmp_path: Path, breaks: dict[str, object]) -> None:
    """The note says by which word our programs are known. An empty one would stand in the
    environment of every program of the person."""
    note = tmp_path / PROGRAM
    note.write_text(json.dumps(NOTE | breaks), encoding="utf-8")
    assert recorded(tmp_path) is None


def test_a_whole_note_names_the_step(tmp_path: Path) -> None:
    assert recorded(tmp_path) is None
    note = tmp_path / PROGRAM
    note.write_text(json.dumps(NOTE)[:-9], encoding="utf-8")
    assert recorded(tmp_path) is None
    note.write_text(json.dumps(NOTE), encoding="utf-8")
    assert recorded(tmp_path) == (Identity(4711, 1_700_000_000, "A-B"), MARK)
    note.write_text(json.dumps(NOTE | {"started": None, "boot": None}), encoding="utf-8")
    assert recorded(tmp_path) == (Identity(4711, None, None), MARK)


def test_a_look_leaves_what_a_red_check_has_said(tmp_path: Path) -> None:
    """The person reads it, and to ask what another release would do is no yes to anything."""
    red, report = Trial.new(tmp_path), Trial.new(tmp_path)
    (red.folder / LOGS / "check").mkdir(parents=True)
    (red.folder / LOGS / "check/stdout").write_text("1 step failed\n", encoding="utf-8")
    clear(tmp_path, only_looks=True)
    assert (red.folder.exists(), report.folder.exists()) == (True, False)
    clear(tmp_path)
    assert left_by_updates(tmp_path) == []


def test_a_program_that_is_just_ending_is_no_reason_to_refuse(tmp_path: Path) -> None:
    """The child of a check that was ended a moment ago. On a busy computer the next update still
    saw it, and told the person to end a program that was gone when they looked."""
    left = Trial.new(tmp_path)
    ends = subprocess.Popen(["/bin/sleep", "1"], cwd=left.folder)
    try:
        clear(tmp_path)
        assert left_by_updates(tmp_path) == []
    finally:
        ends.kill()
        ends.wait()


@pytest.mark.parametrize(
    ("script", "limit_s", "code", "says"),
    [
        ("echo πρώτο; exit 3", 60.0, "ERR_UPDATE_RED", ("πρώτο",)),
        ("echo αρχή; sleep 60", 1.0, "ERR_UPDATE_RED_TIME", ("0", "αρχή")),
        ("yes ναι", 60.0, "ERR_UPDATE_RED_OUTPUT", ("0", "ναι")),
    ],
)
def test_the_reason_of_a_red_step_is_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, script: str, limit_s: float,
    code: str, says: tuple[str, ...],
) -> None:  # fmt: skip
    """Nobody finds in the last words of a check that it was ended because it took too long."""
    from harness_evolve.overlay import checks

    trial = Trial.new(tmp_path)
    trial.tree.mkdir()
    # stands in: the check of a release that is too slow or says too much. The real one takes hours.
    monkeypatch.setattr(checks, "STEPS", (("check", ("/bin/bash", "-c", script), limit_s),))
    monkeypatch.setattr(checks, "_MOST_OUTPUT", 4096)
    with pytest.raises(Refused) as said:
        trial.check(lambda _: None)
    assert (said.value.code, said.value.about[0]) == (code, "check")
    assert said.value.about[1] == str(trial.folder)
    assert said.value.about[2 : 2 + len(says)] == says
    assert (trial.folder / HOME).is_dir()
