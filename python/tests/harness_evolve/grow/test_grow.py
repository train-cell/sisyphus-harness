"""G1 for growth (plan §11.5): a gap that stays becomes one new plugin, staged in the real kernel,
judged by the real kit, and waiting for a person. The kernel, the store, the kit and the program
are the real ones; only the model is played (stands in: the model, in `grow_support.a_writer`)."""

from __future__ import annotations

import json
from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth, Outcome, grow_for
from harness_evolve.grow.look import Inventory, Named
from harness_evolve.grow.plugin import Judged, ToolWriter, organ_id_of
from harness_evolve.observe.cases import Case
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    SMALL,
    WEAK,
    a_writer,
    played_answer,
    played_files,
    two_gaps,
    without_check,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_protocol.client_support import kernel_binary

__all__ = ["desk"]


def gap_of(made: Desk) -> Case:
    return next(one for one in made.work.cases().cases if one.kind == "gap")


def grow(made: Desk, writer: ToolWriter, case: Case, wish: str = "") -> Outcome:
    return grow_for(
        made.system,
        made.home,
        made.clock,
        case,
        writer=writer,
        kernel_bin=kernel_binary(),
        wish=wish,
    )


def staged(made: Desk) -> list[dict[str, object]]:
    items = made.system.call("promotion.candidates", {"limit": 100})["items"]
    return [one["candidate"] for one in items]


def test_a_gap_that_stays_grows_one_plugin_that_is_staged_and_judged_and_not_in_use(
    desk: Desk,
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    case = gap_of(desk)
    folder = desk.home / "stands-in"
    folder.mkdir(parents=True, exist_ok=True)
    outcome = grow(desk, a_writer(folder), case)
    assert isinstance(outcome, Grown), outcome
    assert isinstance(outcome.judged, Judged) and outcome.judged.passed is True
    assert (outcome.judged.negative_total, outcome.judged.negative_refused) == (10, 10)
    assert outcome.artifact_id == organ_id_of(case.case_id)
    kept = [one for one in staged(desk) if one["candidate_id"] == outcome.candidate_id]
    assert len(kept) == 1
    assert kept[0]["status"] == "staged"
    assert kept[0]["mode"] == "organic_growth"
    assert kept[0]["baseline_sha256"] is None
    # The model was asked for the plugin, with the gap and its language, and with nothing else.
    asked = json.loads((folder / "asked.json").read_text())
    assert asked["capability"] == case.at
    assert asked["cause"] == case.cause


def a_gap_is_ready(made: Desk, level: tuple[int, int, int] = ABLE) -> Case:
    measured(made, SMALL, "able" if level == ABLE else "weak", level)
    two_gaps(made.work)
    return gap_of(made)


def test_a_model_of_level_one_cannot_grow_a_plugin_of_this_size(desk: Desk, tmp_path: Path) -> None:
    case = a_gap_is_ready(desk, WEAK)
    outcome = grow(desk, a_writer(tmp_path), case)
    assert isinstance(outcome, NoGrowth)
    assert outcome.code == "ERR_CHANGE_TOO_LARGE"
    assert staged(desk) == []


def test_with_growth_switched_off_nothing_is_asked_and_nothing_is_staged(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_gap_is_ready(desk)
    desk.switches(True, False)
    outcome = grow(desk, a_writer(tmp_path), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "off"
    assert not (tmp_path / "asked.json").exists()
    assert staged(desk) == []


def test_a_plugin_that_the_kit_refuses_is_not_staged(desk: Desk, tmp_path: Path) -> None:
    case = a_gap_is_ready(desk)
    answer = played_answer({**played_files(), "entry.mjs": without_check("n-3")})
    outcome = grow(desk, a_writer(tmp_path, answer), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_KIT_REFUSED"
    assert "negative_battery" in outcome.why
    assert staged(desk) == []


def test_an_answer_that_is_not_the_plugin_text_stages_nothing(desk: Desk, tmp_path: Path) -> None:
    case = a_gap_is_ready(desk)
    outcome = grow(
        desk, a_writer(tmp_path, {"text": "not a plugin", "tokens": 5, "cost_usd": 0.0}), case
    )
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_PLUGIN_TEXT"
    assert staged(desk) == []


def test_a_second_growth_of_a_case_whose_plugin_waits_is_refused(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_gap_is_ready(desk)
    first = grow(desk, a_writer(tmp_path), case)
    assert isinstance(first, Grown)
    second = grow(desk, a_writer(tmp_path), case)
    assert isinstance(second, NoGrowth) and second.code == "busy"
    assert [one["candidate_id"] for one in staged(desk)] == [first.candidate_id]


def test_an_existing_tool_that_does_the_work_is_used_and_nothing_grows(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_gap_is_ready(desk)
    inventory = Inventory(
        tools=(Named("count_lines", "count the lines of a text"),), commands=(), flags=(), guides=()
    )
    outcome = grow_for(
        desk.system,
        desk.home,
        desk.clock,
        case,
        writer=a_writer(tmp_path),
        kernel_bin=kernel_binary(),
        wish="count the lines of a text",
        inventory=inventory,
    )
    assert isinstance(outcome, NoGrowth) and outcome.code == "found"
    assert outcome.looked is not None and outcome.looked.hit is not None
    assert outcome.looked.hit.name == "count_lines"
    assert not (tmp_path / "asked.json").exists()
    assert staged(desk) == []


def test_a_wish_that_names_a_protected_part_asks_nothing_and_stages_nothing(
    desk: Desk, tmp_path: Path
) -> None:
    case = a_gap_is_ready(desk)
    outcome = grow_for(
        desk.system,
        desk.home,
        desk.clock,
        case,
        writer=a_writer(tmp_path),
        kernel_bin=kernel_binary(),
        wish="change the kernel ring 3 guard",
    )
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_PROTECTED"
    assert not (tmp_path / "asked.json").exists()
    assert staged(desk) == []
