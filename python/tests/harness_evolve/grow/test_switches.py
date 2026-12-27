"""What stops a growth before anybody is asked (plan §10.6, H3): the switches of the owner, the
lock of the part, the trials of the day and of the case, and a busy computer."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.economics.amounts import Amount
from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.grow.kinds import ARTIFACT_OF, TOOLPACK
from harness_evolve.grow.plugin import ToolWriter, organ_id_of
from harness_evolve.propose.part import Part
from harness_evolve.propose.trial import Trial
from harness_evolve.switches import PROPOSE
from harness_memory.distill.author import NOT_STARTED
from harness_protocol.client import KernelClient
from tests.harness_evolve.grow.grow_support import (
    CAPABILITY,
    SMALL,
    Json,
    Moved,
    a_writer,
    able,
    folder_at,
    gap_named,
    grow,
    played_answer,
    played_files,
    staged,
    two_gaps,
    without_check,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, held_tokens, runs_of

__all__ = ["desk"]


def broken(number: int) -> Json:
    """A pack that the kit refuses, another one for each number."""
    return played_answer(played_files(entry=f"{without_check('shape')}// {number}\n"))


def asks_nobody(made: Desk, folder: Path, code: str, *says: str) -> None:
    """One growth that ends with this answer, and nothing is asked, staged or set aside."""
    outcome = grow(made, a_writer(folder), gap_named(made, CAPABILITY))
    assert isinstance(outcome, NoGrowth) and outcome.code == code, outcome
    for text in says:
        assert text in outcome.why, outcome.why
    assert not (folder / "asked.json").exists()
    assert staged(made) == []
    assert not runs_of(made) or held_tokens(made) == (0, 0)


def test_each_switch_of_the_owner_stops_it(desk: Desk, tmp_path: Path) -> None:
    able(desk)
    for number, (evolution, growth) in enumerate(((True, False), (False, True), (False, False))):
        desk.switches(evolution, growth)
        asks_nobody(
            desk, folder_at(tmp_path, f"off-{number}"), "off", "switched off", "`evolve on`"
        )
    desk.switches(True, True)
    desk.work.switch(PROPOSE, False)
    asks_nobody(desk, folder_at(tmp_path, "paused"), "off", "evolve.propose", "`evolve on`")
    desk.work.switch(PROPOSE, True)

    # A person has written the file by hand, or it is gone, as before the first switch. Both count
    # as off.
    switch = desk.home / "config" / "killswitch.json"
    kept = switch.read_text(encoding="utf-8")
    switch.write_text("{", encoding="utf-8")
    asks_nobody(desk, folder_at(tmp_path, "broken"), "off", "not_json", "`doctor`")
    switch.unlink()
    asks_nobody(desk, folder_at(tmp_path, "missing"), "off", "switched off", "`evolve on`")
    switch.write_text(kept, encoding="utf-8")
    outcome = grow(desk, a_writer(folder_at(tmp_path, "on")), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, Grown), outcome


def test_a_busy_computer_rests_and_a_quiet_one_goes_on_the_same_day(
    desk: Desk, tmp_path: Path
) -> None:
    able(desk)
    desk.work.lab.is_busy(True)
    asks_nobody(desk, folder_at(tmp_path, "busy"), "rests", "load")
    desk.work.lab.is_busy(False)
    outcome = grow(desk, a_writer(folder_at(tmp_path, "quiet")), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, Grown), outcome


def test_one_part_has_one_lock_so_a_second_growth_of_it_waits(desk: Desk, tmp_path: Path) -> None:
    case = able(desk)
    part = Part(organ_id_of(case.case_id), ARTIFACT_OF[TOOLPACK], "1.0.0", None, {})
    folder = folder_at(tmp_path, "second")
    # The kernel tells who holds a lock by the connection, so somebody else has another one.
    with (
        KernelClient.connect(desk.home, "system") as other,
        Trial(other, desk.home, desk.clock, case, part, "local", lambda: []) as holder,
    ):
        holder.begin(Amount.of(0.0, 1_000, 1.0))
        outcome = grow(desk, a_writer(folder), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "busy", outcome
    assert not (folder / "asked.json").exists()


def test_a_failed_attempt_rests_a_day_and_a_case_gets_three_of_them(
    moved: Moved, tmp_path: Path
) -> None:
    made = moved.desk
    case = able(made)
    for number in range(3):
        if number:
            moved.days(1)
        outcome = grow(made, a_writer(folder_at(tmp_path, f"try-{number}"), broken(number)), case)
        assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_KIT", outcome
        assert held_tokens(made) == (0, 0)
        folder = folder_at(tmp_path, f"soon-{number}")
        waiting = grow(made, a_writer(folder), case)
        # After the third one no day of rest helps any more.
        code, says = ("rests", "3 trials") if number == 2 else ("cooldown", "24 hours")
        assert isinstance(waiting, NoGrowth) and waiting.code == code, waiting
        assert says in waiting.why and "ERR_" not in waiting.why, waiting
        # Whoever asks in vain holds none of the money of the day.
        assert held_tokens(made) == (0, 0)
        assert not (folder / "asked.json").exists()
    moved.days(1)
    fourth = grow(made, a_writer(folder_at(tmp_path, "fourth")), case)
    assert isinstance(fourth, NoGrowth) and fourth.code == "rests", fourth
    assert "3 trials" in fourth.why
    assert {one["status"] for one in staged(made)} == {"rejected"}


def test_the_same_tool_that_was_thrown_away_does_not_come_back(
    moved: Moved, tmp_path: Path
) -> None:
    made = moved.desk
    case = able(made)
    first = grow(made, a_writer(folder_at(tmp_path, "first"), broken(0)), case)
    assert isinstance(first, NoGrowth) and first.code == "ERR_KIT", first
    moved.days(1)
    again = grow(made, a_writer(folder_at(tmp_path, "again"), broken(0)), case)
    assert isinstance(again, NoGrowth) and again.code == "ERR_CHANGE_KNOWN", again
    assert "does not take what the model wrote" in again.why, again
    assert held_tokens(made) == (0, 0)


def test_the_day_has_its_limit_of_trials_for_all_parts(moved: Moved, tmp_path: Path) -> None:
    made = moved.desk
    made.limits(max_per_cluster=3, cooldown_hours=24, max_per_day=1)
    first = grow(made, a_writer(folder_at(tmp_path, "first"), broken(0)), able(made))
    assert isinstance(first, NoGrowth) and first.code == "ERR_KIT", first
    two_gaps(made.work, "send_fax")
    folder = folder_at(tmp_path, "second")
    second = grow(made, a_writer(folder), gap_named(made, "send_fax"))
    assert isinstance(second, NoGrowth) and second.code == "rests", second
    assert "1 trials" in second.why
    assert not (folder / "asked.json").exists()


def test_a_model_that_never_starts_is_said_plainly(desk: Desk, tmp_path: Path) -> None:
    case = able(desk)
    missing = ToolWriter([str(tmp_path / "no-such-model")], SMALL, most_usd=0.0, seconds=5)
    outcome = grow(desk, missing, case)
    assert isinstance(outcome, NoGrowth) and outcome.code == NOT_STARTED, outcome
    assert "did not start, so nothing was written" in outcome.why and "24 hours" in outcome.why
    assert staged(desk) == [] and held_tokens(desk) == (0, 0)
