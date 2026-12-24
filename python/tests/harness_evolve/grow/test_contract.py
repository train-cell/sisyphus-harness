"""The contract that the growth sends is the one that the kernel keeps (plan H10). `promotion.candidates`
gives each item with its `contract`; the test compares its baseline, weakness, change, expected fixes
and undo with what a person would read for this case. The kernel is the real one."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown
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
from tests.harness_evolve.propose.propose_support import Desk, desk, measured

__all__ = ["desk"]


def test_the_kernel_keeps_the_contract_that_the_growth_sent(desk: Desk, tmp_path: Path) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    case = gap_named(desk, CAPABILITY)
    folder = folder_at(tmp_path, "contract")
    outcome = grow(desk, a_writer(folder), case)
    assert isinstance(outcome, Grown), outcome

    items = desk.system.call("promotion.candidates", {"limit": 100})["items"]
    item = next(one for one in items if one["candidate"]["candidate_id"] == outcome.candidate_id)
    candidate, contract = item["candidate"], item["contract"]
    assert candidate["baseline_sha256"] is None, "a new part has no baseline"
    assert candidate["mode"] == contract["mode"] == "organic_growth"
    assert contract["candidate_id"] == outcome.candidate_id
    assert contract["expected_risks"] == []
    assert contract["expected_cost_delta"] is None and contract["expected_time_delta"] is None

    # The weakness and the change are what a person reads, in the language of the case.
    weakness = {
        "en": f"In {case.independent} independent tasks of the last 30 days a tool was missing: "
        f"{CAPABILITY}.",
        "el": f"Σε {case.independent} ανεξάρτητες δουλειές των τελευταίων 30 ημερών έλειπε ένα "
        f"εργαλείο: {CAPABILITY}.",
    }
    change = {
        "en": f"A new tool for {CAPABILITY}, which the kit has judged",
        "el": f"Νέο εργαλείο για {CAPABILITY}, που το έκρινε το kit",
    }
    assert contract["weakness"] in weakness.values(), contract["weakness"]
    assert contract["change"] in change.values(), contract["change"]
    assert contract["weakness"] == weakness.get(case.language or "en", weakness["en"]), (
        case.language,
        contract["weakness"],
    )
    # The expected fixes are the tasks of the case, one by one.
    fixed = [one["task_id"] for one in contract["expected_fixes"]]
    assert fixed == [one.task_id for one in case.occasions], (fixed, case.occasions)
    assert all(one["outcome"] for one in contract["expected_fixes"]), contract
    # The undo says how to put the new part away, by its id and by the kernel's own call.
    action = contract["undo"][0]["action"]
    assert outcome.artifact_id in action and "store.archive_organ" in action, contract["undo"]
