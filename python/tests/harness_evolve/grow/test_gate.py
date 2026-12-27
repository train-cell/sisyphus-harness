"""The gate and the owner (plan H3, §11.5): a grown pack waits for its trial, and after that for the
yes of the owner. The word of the gate is written by the function of the kernel itself
(stands in: a whole trial of the arena, some two thousand attempts; `test_trial.py` has a small
one). Everything after the word is the kernel's own work."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.observe.cases import GAP, Case
from harness_evolve.propose import Proposal
from harness_protocol.client import KernelError
from tests.harness_evolve.grow.grow_support import (
    a_writer,
    able,
    folder_at,
    grow,
    proposal_of,
)
from tests.harness_evolve.observe.evolve_support import PROJECT, Json
from tests.harness_evolve.rollout.rollout_support import Road, a_road


@pytest.fixture
def road() -> Iterator[Road]:
    yield from a_road()


def made_in(road: Road, tmp_path: Path) -> Proposal:
    outcome = grow(road.desk, a_writer(folder_at(tmp_path, "grown")), able(road.desk))
    assert isinstance(outcome, Grown), outcome
    [case] = gaps_in(road)
    return proposal_of(road.desk, outcome, case)


def gaps_in(road: Road) -> list[Case]:
    return [one for one in road.desk.work.cases().cases if one.kind == GAP]


def status_of(road: Road) -> str:
    [found] = road.desk.candidates()
    return str(found["candidate"]["status"])


def refused(road: Road, made: Proposal, method: str, **more: str) -> str:
    wish: Json = {"candidate_id": made.candidate_id, **more}
    who = road.desk.owner if method == "promotion.approve" else road.desk.system
    with pytest.raises(KernelError) as problem:
        who.call(method, wish)
    return problem.value.code


def test_nobody_can_say_yes_before_the_gate_and_the_pack_waits_for_the_owner_after_it(
    road: Road, tmp_path: Path
) -> None:
    made = made_in(road, tmp_path)
    yes = {"candidate_sha256": made.sha256}
    # The kit alone is no word of the gate.
    assert refused(road, made, "promotion.approve", **yes)
    assert refused(road, made, "promotion.start_shadow", pilot_project_id=PROJECT)
    road.decided(made)
    assert status_of(road) != "promoted"
    assert road.live(made.artifact_id) is None

    # Asked for once more, it says where it stands and asks nobody.
    folder = folder_at(tmp_path, "again")
    [case] = gaps_in(road)
    again = grow(road.desk, a_writer(folder), case)
    assert isinstance(again, NoGrowth) and again.code == "waits", again
    assert made.candidate_id in again.why
    assert not (folder / "asked.json").exists()

    # Another version than the one that the owner has read is not what they say yes to.
    assert refused(road, made, "promotion.approve", candidate_sha256="0" * 64)
    road.yes(made)
    assert road.live(made.artifact_id) is None


def test_after_the_yes_and_its_time_of_watching_the_pack_is_in_use(
    road: Road, tmp_path: Path
) -> None:
    made = made_in(road, tmp_path)
    road.in_use(made)
    assert road.live(made.artifact_id) == made.sha256
    # What is in use answers the same gap, so nothing grows a second time.
    folder = folder_at(tmp_path, "again")
    [case] = gaps_in(road)
    again = grow(road.desk, a_writer(folder), case)
    assert isinstance(again, NoGrowth) and again.code == "found", again
    assert again.looked is not None and again.looked.hit is not None
    assert (again.looked.hit.kind, again.looked.hit.action) == ("plugin", "use")
    assert not (folder / "asked.json").exists()


def test_what_the_owner_rejects_never_goes_on(road: Road, tmp_path: Path) -> None:
    made = made_in(road, tmp_path)
    road.decided(made)
    wish: Json = {"candidate_id": made.candidate_id, "reason": "owner_rejected"}
    assert road.desk.owner.call("promotion.reject", wish)["status"] == "rejected"
    wanted = refused(road, made, "promotion.start_shadow", pilot_project_id=PROJECT)
    assert wanted == "ERR_INVALID_TRANSITION"
    assert road.live(made.artifact_id) is None
