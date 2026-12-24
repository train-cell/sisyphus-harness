"""The kill switch of growth, written by hand as an editor would (plan §10.6, H3). The kernel reads
`config/killswitch.json` at each question, so a broken file and a missing file both mean off: nothing
is asked of the model and nothing is staged. No stand-in is used; the kernel is the real one."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import NoGrowth
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.propose.propose_support import Desk, desk, measured

__all__ = ["desk"]


def test_a_switch_file_that_is_broken_or_missing_means_growth_is_off(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    switch = desk.home / "config" / "killswitch.json"
    assert switch.is_file(), "the owner's yes is in the file before the edit"
    # The kernel names the fault of the file; the reason for a person says it too.
    for state, fault in (("broken", "not_json"), ("missing", "missing")):
        if state == "broken":
            switch.write_text("{", encoding="utf-8")
        else:
            switch.unlink()
        folder = folder_at(tmp_path, state)
        outcome = grow(desk, a_writer(folder), gap_named(desk, CAPABILITY))
        assert isinstance(outcome, NoGrowth), (state, outcome)
        # Our own reason, in the language of the case, not the kernel's text.
        ours = "cannot be read" in outcome.why or "δεν διαβάζεται" in outcome.why
        assert outcome.code == "off" and fault in outcome.why and ours, (state, outcome)
        assert not (folder / "asked.json").exists(), state
    assert staged(desk) == []
