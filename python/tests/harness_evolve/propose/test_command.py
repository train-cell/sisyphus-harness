"""`python -m harness_evolve` from real runs to a proposal: every step is its own process, the
kernel is the real one, and the examples are tried in the real arena with the real graders.

stands in: the arm, for a model, which is outside of us. It answers a task wrong, as a real one did
in the runs before.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from harness_evolve.propose.part import of_model
from tests.harness_evolve.observe.evolve_support import MISSED, PROPOSE, Call, Json, Task
from tests.harness_evolve.observe.test_program import places, started
from tests.harness_evolve.observe.test_reproduce import arm
from tests.harness_evolve.propose.propose_support import Desk, held_tokens, runs_of

__all__ = ["places"]

ASTRAY = Task([Call("read", "ERR_PATH_OUTSIDE")], "failed", "repeated_failure")
RULE = f"rule.for-{of_model('small')}"
WRONG = 'end = {"status": "done"}\n'
RIGHT = """
shop = re.search(r"`(shop-[^`]+)` took over", pathlib.Path("README.md").read_text())[1]
days = int(re.search(r"keep_days = ([0-9]+)", pathlib.Path(shop, "shop.toml").read_text())[1])
end = {"status": "done", "project": shop, "days": days}
"""


@pytest.fixture
def seen(desk: Desk) -> Desk:
    """Three tasks that went astray, one in which a file was missing, and one that went well."""
    for number in range(3):
        desk.work.run(f"Διόρθωσε το αρχείο {number}", ASTRAY)
    for number in range(2):
        desk.work.run(f"Διάβασε το αρχείο {number}", MISSED)
    desk.work.run("Read b.txt", Task(language="en"))
    assert started(desk.work, "observe")[0] == 0
    return desk


def test_from_failures_to_one_proposal_that_the_owner_can_read(
    seen: Desk, places: None, tmp_path: Path
) -> None:
    work = seen.work
    code, ranked, _ = started(work, "rank")
    # Nobody has said what these runs cost, so they are compared by their tokens.
    assert (code, ranked["by"]) == (0, "tokens")
    first, second = ranked["cases"]
    assert [(one["cause"], one["lane"], one["goes"]) for one in (first, second)] == [
        ("wrong_project", "correctness", True),
        ("missing_input", "correctness", True),
    ]
    assert "δεν χρειάζεται να βγάλει το κόστος του" in first["why"]

    (tmp_path / "arm.json").write_text(json.dumps(arm(WRONG)))
    words = ("--arm", str(tmp_path / "arm.json"))
    code, made, said = started(work, "propose", "--case", first["case_id"], *words)
    assert (code, made["proposed"]) == (0, True), f"{made} {said}"
    [kept] = seen.candidates()
    assert kept["candidate"]["candidate_id"] == made["candidate_id"]
    assert kept["candidate"]["artifact_id"] == made["artifact_id"]
    # The kernel has found the same case in what the observer has written down.
    assert kept["economics"]["exempt_reason"] == "correctness"
    # The examples that went wrong in the arena are the ones that the change has to cure.
    shown = {one["task_id"] for one in kept["contract"]["expected_fixes"]}
    cases = seen.home / "evals" / "cases" / first["case_id"]
    assert shown == {one.name for one in (cases / "suite" / "tasks").iterdir()}
    assert len(shown) == 2
    assert held_tokens(seen)[0] > 0
    # Nothing in use has changed.
    assert not list(seen.home.glob("store/artifacts/*/live/*"))

    # The other case is cured by no change, and no attempt is made for it.
    code, none, _ = started(work, "propose", "--case", second["case_id"], *words)
    assert (code, none["proposed"], none["code"]) == (0, False, "check_input")
    assert "Έλεγξε την είσοδο" in none["reason"]
    assert not (seen.home / "evals" / "cases" / second["case_id"]).exists()


def test_a_weakness_that_is_gone_costs_no_trial(seen: Desk, places: None, tmp_path: Path) -> None:
    first = started(seen.work, "rank")[1]["cases"][0]
    # This arm reads which shop sells now, as the task wants it.
    (tmp_path / "arm.json").write_text(json.dumps(arm(RIGHT)))
    words = ("--case", first["case_id"], "--arm", str(tmp_path / "arm.json"))
    code, none, said = started(seen.work, "propose", *words)
    assert (code, none["proposed"], none["code"]) == (0, False, "not_shown"), said
    assert seen.candidates() == []
    assert not [run_id for run_id in runs_of(seen) if run_id.startswith("evolve-")]


def test_a_file_that_names_no_model_is_refused_before_anything_is_tried(
    seen: Desk, tmp_path: Path
) -> None:
    first = started(seen.work, "rank")[1]["cases"][0]
    (tmp_path / "arm.json").write_text(json.dumps(arm(WRONG)))
    named: Json = {"provider_id": "local", "model_id": "able", "version": "rev-1"}
    wrong: tuple[object, ...] = (
        [],
        named,
        {"command": [], **named},
        {"command": [sys.executable, 1], **named},
        {"command": ["x"], **named, "version": ""},
        {"command": ["x"], **named, "level": 2},
        {"command": ["x"], **named, "most_usd": -1},
        {"command": ["x"], **named, "most_usd": "0"},
    )
    for told in wrong:
        (tmp_path / "writer.json").write_text(json.dumps(told))
        words = ("--case", first["case_id"], "--arm", str(tmp_path / "arm.json"))
        writer = ("--writer", str(tmp_path / "writer.json"))
        code, _, said = started(seen.work, "propose", *words, *writer)
        assert (code, "ERR_WRITER" in said) == (1, True), told
    assert not (seen.home / "evals").exists()


def test_with_the_switch_off_nothing_is_proposed(seen: Desk, tmp_path: Path) -> None:
    first = started(seen.work, "rank")[1]["cases"][0]
    seen.work.switch(PROPOSE, False)
    (tmp_path / "arm.json").write_text(json.dumps(arm(WRONG)))
    words = ("--case", first["case_id"], "--arm", str(tmp_path / "arm.json"))
    code, _, said = started(seen.work, "propose", *words)
    assert (code, "ERR_EVOLVE_OFF" in said) == (1, True)
    assert not (seen.home / "evals").exists()
