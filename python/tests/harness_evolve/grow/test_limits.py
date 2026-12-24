"""The owner's limits of growth (plan §10.6, H10): one lock per part, three trials per case, a day
between two trials of one part, a daily limit of trials, and a pause by the owner. The kernel holds
each of them, and the growth reports the reason as it is given. Time is the kernel's own, moved by
the file of `moved`."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import COMPARISON, NoGrowth
from harness_evolve.grow.grow import grow_for as grow_with
from harness_evolve.grow.kinds import ARTIFACT_OF, TOOLPACK
from harness_evolve.grow.plugin import organ_id_of
from harness_evolve.propose.part import Part
from harness_evolve.propose.runs import NOBODY
from harness_evolve.propose.trial import Trial
from harness_evolve.switches import PROPOSE
from harness_protocol.client import KernelClient
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    Moved,
    a_writer,
    folder_at,
    gap_named,
    grow,
    played_answer,
    played_files,
    two_gaps,
    without_check,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_protocol.client_support import kernel_binary

__all__ = ["desk"]
BROKEN = played_answer({**played_files(), "entry.mjs": without_check("n-3")})


def staged(made: Desk) -> list[str]:
    items = made.system.call("promotion.candidates", {"limit": 100})["items"]
    return [one["candidate"]["candidate_id"] for one in items]


def test_one_part_has_one_lock_so_a_second_growth_of_it_waits(desk: Desk, tmp_path: Path) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    case = gap_named(desk, CAPABILITY)
    part = Part(organ_id_of(case.case_id), ARTIFACT_OF[TOOLPACK], "1.0.0", None, {})
    holder = Trial(desk.system, desk.home, desk.clock, case, part, NOBODY, lambda: [])
    folder = folder_at(tmp_path, "second")
    with holder:
        holder.begin(COMPARISON)
        with KernelClient.connect(desk.home, "system") as other:
            outcome = grow_with(
                other,
                desk.home,
                desk.clock,
                case,
                writer=a_writer(folder),
                kernel_bin=kernel_binary(),
            )
    assert isinstance(outcome, NoGrowth) and outcome.code == "busy", outcome
    assert not (folder / "asked.json").exists()


def test_a_case_gets_three_trials_and_no_fourth(moved: Moved, tmp_path: Path) -> None:
    made = moved.desk
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    case = gap_named(made, CAPABILITY)
    for number in range(3):
        if number:
            moved.days(1)
        outcome = grow(made, a_writer(folder_at(tmp_path, f"try-{number}"), BROKEN), case)
        assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_KIT_REFUSED", outcome
    moved.days(1)
    fourth = grow(made, a_writer(folder_at(tmp_path, "fourth")), case)
    assert isinstance(fourth, NoGrowth) and fourth.code == "rests", fourth
    assert "3 trials" in fourth.why
    assert staged(made) == []


def test_the_day_has_its_limit_of_trials_for_all_parts(moved: Moved, tmp_path: Path) -> None:
    made = moved.desk
    made.limits(max_per_cluster=3, cooldown_hours=24, max_per_day=1)
    measured(made, SMALL, "able", ABLE)
    two_gaps(made.work)
    two_gaps(made.work, "send_fax")
    first = grow(made, a_writer(folder_at(tmp_path, "first"), BROKEN), gap_named(made, CAPABILITY))
    assert isinstance(first, NoGrowth) and first.code == "ERR_KIT_REFUSED", first
    second_folder = folder_at(tmp_path, "second")
    second = grow(made, a_writer(second_folder), gap_named(made, "send_fax"))
    assert isinstance(second, NoGrowth) and second.code == "rests", second
    assert "1 trials" in second.why
    assert not (second_folder / "asked.json").exists()


def test_the_owner_can_pause_growth_and_nothing_is_asked(desk: Desk, tmp_path: Path) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    desk.work.switch(PROPOSE, False)
    folder = folder_at(tmp_path, "paused")
    outcome = grow(desk, a_writer(folder), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, NoGrowth) and outcome.code == "off", outcome
    assert not (folder / "asked.json").exists()
    assert staged(desk) == []
