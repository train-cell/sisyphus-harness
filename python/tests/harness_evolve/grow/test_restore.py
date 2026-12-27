"""Look first for the tool packs that are there or were there (plan H3, §12): one in use is used,
and one that was put away comes back with the command of whoever has put it away. The kernel and the
store are the real ones. Only the way into use is short here (`goes_live`, the switch of the store
itself); `test_gate.py` has the whole one."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.observe.cases import Case
from tests.harness_evolve.grow.grow_support import CAPABILITY, a_writer, able, folder_at, grow
from tests.harness_evolve.propose.propose_support import Desk, desk, goes_live

__all__ = ["desk"]


def in_use(made: Desk, tmp_path: Path) -> tuple[Grown, Case]:
    case = able(made)
    outcome = grow(made, a_writer(folder_at(tmp_path, "grown")), case)
    assert isinstance(outcome, Grown), outcome
    goes_live(made, outcome.artifact_id, outcome.sha256)
    return outcome, case


def found(made: Desk, tmp_path: Path, case: Case, action: str, wish: str = "") -> str:
    """The command that helps, when the look finds the pack and asks nobody."""
    folder = folder_at(tmp_path, f"asks-{action}")
    again = grow(made, a_writer(folder), case, wish)
    assert isinstance(again, NoGrowth) and again.code == "found", again
    assert again.looked is not None and again.looked.hit is not None
    hit = again.looked.hit
    assert (hit.kind, hit.name, hit.action) == ("plugin", CAPABILITY, action)
    assert not (folder / "asked.json").exists()
    # What the pack says that it does is there for the person to read.
    assert CAPABILITY in again.why and "Counts the lines of a text" in again.why, again.why
    return hit.command


def test_a_pack_in_use_or_put_away_answers_the_gap_with_the_command_that_helps(
    desk: Desk, tmp_path: Path
) -> None:
    outcome, case = in_use(desk, tmp_path)
    name = outcome.artifact_id
    assert found(desk, tmp_path, case, "use") == ""
    # In Greek it is found by its own Greek words.
    found(desk, tmp_path, case, "use", "μέτρησε γραμμές κειμένου")

    desk.owner.call("store.archive_organ", {"artifact_id": name})
    assert f"plugins restore {name}" == found(desk, tmp_path, case, "restore")
    desk.owner.call("store.restore_organ", {"artifact_id": name})
    found(desk, tmp_path, case, "use")

    # What the owner has turned off, only the owner turns on.
    desk.owner.call("store.disable_organ", {"artifact_id": name})
    assert f"plugin on {name}" == found(desk, tmp_path, case, "turn_on")
