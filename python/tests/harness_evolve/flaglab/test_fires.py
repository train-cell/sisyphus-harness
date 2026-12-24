"""The fires of the flags, read from the batches of the search (plan §10.2, card M4.5).

Pure file rules: what an arm's output reported is written in its batch, and the counts come from
the batch alone, so no time window and no page of telemetry can cut them.
"""

from __future__ import annotations

from pathlib import Path

from harness_evolve.flaglab.fires import fired_in, record_fire

GOOD = "context.compaction"
OTHER = "tools.deferral"


def test_a_flag_that_fired_in_an_output_ran(tmp_path: Path) -> None:
    record_fire(tmp_path, "set-00", [GOOD], "digest-1")
    counts = fired_in(tmp_path)
    assert counts[GOOD] == 1
    assert OTHER not in counts


def test_the_same_output_counts_once(tmp_path: Path) -> None:
    """A run that is read again, after a regrade or a stop, writes the same output again."""
    record_fire(tmp_path, "set-00", [GOOD], "digest-1")
    record_fire(tmp_path, "set-00", [GOOD], "digest-1")
    assert fired_in(tmp_path)[GOOD] == 1


def test_outputs_of_every_arm_of_the_batch_count(tmp_path: Path) -> None:
    record_fire(tmp_path, "set-00", [GOOD], "digest-1")
    record_fire(tmp_path, "set-01", [GOOD], "digest-2")
    assert fired_in(tmp_path)[GOOD] == 2


def test_a_batch_that_stopped_keeps_its_fires(tmp_path: Path) -> None:
    """Counting after a stop, from a new call with nothing kept in memory, gives the same counts: a
    flag that ran before the stop is not dead after it."""
    record_fire(tmp_path, "set-00", [GOOD], "digest-1")
    again = fired_in(Path(str(tmp_path)))
    assert again == {GOOD: 1}
