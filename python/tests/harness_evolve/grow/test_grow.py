"""A gap that stays becomes one tool pack (plan §10.7, §11.5 G1): staged in the real kernel, checked
by the kit that the kernel starts itself, and waiting for its trial and for a person. Only the model
is played (stands in: the model, in `grow_support.a_writer`)."""

from __future__ import annotations

import json
from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth
from harness_evolve.grow.look import Inventory, Named
from harness_evolve.grow.plugin import RULES, organ_id_of
from harness_evolve.observe.cases import open_cases
from harness_evolve.observe.observer import Observer
from harness_evolve.propose.writer import Model
from harness_evolve.prove.ability import EXAMPLES
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    WEAK,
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
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    Desk,
    desk,
    held_tokens,
    measured,
    runs_of,
    used_tokens,
    whole_comparison,
)

__all__ = ["desk"]


def item_of(made: Desk, candidate_id: str) -> Json:
    items = made.system.call("promotion.candidates", {"limit": 100})["items"]
    found: Json = next(x for x in items if x["candidate"]["candidate_id"] == candidate_id)
    return found


def test_a_gap_that_stays_grows_one_pack_that_has_passed_the_kit_and_is_not_in_use(
    desk: Desk, tmp_path: Path
) -> None:
    case = able(desk)
    before = open_cases(desk.system, desk.clock)
    outcome = grow(desk, a_writer(tmp_path), case)
    assert isinstance(outcome, Grown), outcome

    # One change, of the smallest kind that can do it, with nothing before it.
    [candidate] = staged(desk)
    assert candidate["candidate_id"] == outcome.candidate_id
    assert candidate["artifact_id"] == outcome.artifact_id == organ_id_of(case.case_id)
    assert (candidate["mode"], candidate["trust_ring"]) == ("organic_growth", "ring_2b")
    assert candidate["baseline_sha256"] is None
    assert candidate["status"] in ("staged", "evaluating")
    live = desk.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert {one["artifact_id"]: one["current_sha256"] for one in live}[outcome.artifact_id] is None

    # What the kernel has written down about the kit is about these bytes.
    receipt = outcome.receipt
    assert receipt["passed"] is True and receipt["failed"] == []
    assert receipt["negative_total"] == receipt["negative_refused"] >= 20
    assert receipt["checks_passed"] == receipt["checks_total"] > 10

    # The contract names what the pack puts right: tasks that the trial can really make.
    contract = item_of(desk, outcome.candidate_id)["contract"]
    fixed = [one["task_id"] for one in contract["expected_fixes"]]
    assert fixed == [f"{case.case_id}-{number}" for number in range(1, EXAMPLES + 1)]
    assert contract["weakness"].startswith("In 2 independent tasks of the last 30 days")
    assert CAPABILITY in contract["weakness"] and CAPABILITY in contract["change"]
    # The owner reads the rights and the price in words, and not only in the difference.
    versions = desk.home / "store" / "artifacts" / outcome.artifact_id / "versions"
    manifest = json.loads((versions / outcome.sha256 / "organ.json").read_text())
    price = manifest["prompt_cost_tokens"]
    assert "none of your files and has no network" in contract["change"]
    assert f"about {price} tokens" in contract["change"]
    assert contract["undo"] and contract["expected_risks"] == []
    assert item_of(desk, outcome.candidate_id)["economics"].get("exempt_reason") is None

    # The model has the gap, its language and the rules, and nothing of the runs.
    asked = json.loads((tmp_path / "asked.json").read_text())
    assert (asked["capability"], asked["cause"]) == (CAPABILITY, case.cause)
    assert (asked["language"], asked["kind"]) == ("en", "toolpack")
    assert asked["rules"] == list(RULES) and "ERR_SHAPE" in asked["codes"]
    assert set(asked) == {*("capability", "language", "cause", "kind", "files", "rules", "codes")}

    # The answer is paid, the whole comparison is set aside, and the answer itself is not kept.
    assert used_tokens(desk) == 900
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
    assert list((desk.home / "candidates").glob("*.answer.json")) == []

    # None of it is work of the person, so the observer has seen nothing new.
    look = Observer(desk.system, desk.clock).look()
    assert (look.runs, look.done, look.failed) == (0, 0, 0)
    assert open_cases(desk.system, desk.clock) == before


def test_a_gap_with_a_greek_name_grows_too(desk: Desk, tmp_path: Path) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work, "μέτρησε_γραμμές")
    outcome = grow(desk, a_writer(tmp_path), gap_named(desk, "μέτρησε_γραμμές"))
    assert isinstance(outcome, Grown), outcome
    asked = json.loads((tmp_path / "asked.json").read_text())
    assert asked["capability"] == "μέτρησε_γραμμές"


def test_the_same_wish_again_asks_no_model_and_makes_no_second_change(
    desk: Desk, tmp_path: Path
) -> None:
    case = able(desk)
    first = grow(desk, a_writer(folder_at(tmp_path, "first")), case)
    assert isinstance(first, Grown), first
    told: list[str] = []
    second = grow(desk, a_writer(folder_at(tmp_path, "second")), case, progress=told.append)
    assert isinstance(second, Grown), second
    assert (second.candidate_id, second.sha256) == (first.candidate_id, first.sha256)
    assert not (tmp_path / "second" / "asked.json").exists()
    assert len(staged(desk)) == 1
    assert any("no model is asked again" in line for line in told), told


def test_a_pack_that_the_kit_refuses_is_rejected_with_its_reason_and_costs_nothing_more(
    desk: Desk, tmp_path: Path
) -> None:
    case = able(desk)
    # The model forgets one check, and says so in no case of its own.
    files = played_files(entry=without_check("member"))
    cases = json.loads(files["cases.json"])
    cases["negative"] = [one for one in cases["negative"] if one["case_id"] != "n-2"]
    more = {"case_id": "n-11", "input": {"tool": "x", "args": {"text": "b"}}, "refuse": "ERR_TOOL"}
    cases["negative"].append(more)
    files["cases.json"] = json.dumps(cases)
    outcome = grow(desk, a_writer(tmp_path, played_answer(files)), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "ERR_KIT", outcome
    # Only a case of ours could see it.
    assert "negative_battery" in outcome.why and "ours-" in outcome.why, outcome.why
    [candidate] = staged(desk)
    assert candidate["status"] == "rejected"
    assert held_tokens(desk) == (0, 0)


def test_a_model_that_has_shown_too_little_is_not_asked_and_begins_no_trial(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "weak", WEAK)
    two_gaps(desk.work)
    case = gap_named(desk, CAPABILITY)
    outcome = grow(desk, a_writer(folder_at(tmp_path, "weak")), case)
    assert isinstance(outcome, NoGrowth) and outcome.code == "level", outcome
    assert SMALL.model_id in outcome.why and "no model was asked" in outcome.why
    assert not (tmp_path / "weak" / "asked.json").exists()
    assert staged(desk) == [] and runs_of(desk) == {}
    # Nothing was tried, so nothing has to rest: an able model can do it at once.
    able_one = Model("local", "larger", "rev-1")
    measured(desk, able_one, "able", ABLE)
    writer = a_writer(folder_at(tmp_path, "able"))
    writer.model = able_one
    again = grow(desk, writer, case)
    assert isinstance(again, Grown), again


def test_an_existing_tool_that_does_the_work_is_used_unless_the_owner_says_that_is_not_it(
    desk: Desk, tmp_path: Path
) -> None:
    case = able(desk)
    inventory = Inventory(tools=(Named("count_lines", "counts the lines of a text"),))
    folder = folder_at(tmp_path, "found")
    outcome = grow(desk, a_writer(folder), case, inventory=inventory)
    assert isinstance(outcome, NoGrowth) and outcome.code == "found", outcome
    assert outcome.looked is not None and outcome.looked.hit is not None
    assert outcome.looked.hit.name == "count_lines" and "count_lines" in outcome.why
    assert not (folder / "asked.json").exists()
    assert staged(desk) == []

    anyway = grow(desk, a_writer(folder), case, inventory=inventory, is_new=True)
    assert isinstance(anyway, Grown), anyway
