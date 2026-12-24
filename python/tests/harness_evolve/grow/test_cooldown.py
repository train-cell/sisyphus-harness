"""The cooldown of a part counts an attempt that asked nobody (plan §10.6, H3). The kernel counts
every trial that began, from its beginning (ERR_COOLDOWN, crates/harness-guards/src/loops.rs), so an
attempt whose model never started, and which therefore asked nobody, still makes the part wait 24
hours. A stop of the person after the trial began is counted in the same way. This test shows the
rule with a model that does not exist; the kernel is the real one."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.grow.plugin import ToolWriter
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    Moved,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.propose.propose_support import measured

__all__ = ["Moved"]


def test_an_attempt_whose_model_never_started_still_makes_the_part_wait_a_day(
    moved: Moved, tmp_path: Path
) -> None:
    made = moved.desk
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    case = gap_named(made, CAPABILITY)
    missing = ToolWriter([str(tmp_path / "no-such-model")], SMALL, most_usd=0.0, seconds=5)
    first = grow(made, missing, case)
    assert isinstance(first, NoGrowth) and first.code != "cooldown", first

    folder = folder_at(tmp_path, "waiting")
    waiting = grow(made, a_writer(folder), case)
    assert isinstance(waiting, NoGrowth) and waiting.code == "cooldown", waiting
    assert "ERR_COOLDOWN" in waiting.why and "24 hours" in waiting.why, waiting
    assert not (folder / "asked.json").exists(), "nothing is asked while the part waits"
    assert staged(made) == []

    moved.days(1)
    later = grow(made, a_writer(folder_at(tmp_path, "later")), case)
    assert isinstance(later, Grown), later
