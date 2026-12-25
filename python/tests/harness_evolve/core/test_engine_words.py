"""`python -m harness_evolve core` and `bundle` as programs of their own: what they refuse before a
model is asked or anything is spent. The whole way is in suite B (docs/CORE-REPAIRS.md)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from harness_evolve.clock import SystemClock
from harness_evolve.observe.cases import open_cases
from tests.harness_evolve.core.core_bench import smaller_ones_fail
from tests.harness_evolve.core.written_author import __file__ as AUTHOR
from tests.harness_evolve.observe.evolve_support import Json, Task
from tests.harness_evolve.observe.test_program import places, started
from tests.harness_evolve.observe.test_reproduce import arm
from tests.harness_evolve.propose.propose_support import Desk, held_tokens
from tests.harness_evolve.propose.test_command import ASTRAY, WRONG

__all__ = ["places"]

GOOD: Json = {
    "command": ["python3", AUTHOR, "τι.json"],
    "provider_id": "local", "model_id": "able", "version": "rev-1", "quantization": "Q8",
    "most_tokens": 9_000, "most_usd": 0.0,
}  # fmt: skip


@pytest.fixture
def case(desk: Desk) -> str:
    for number in range(2):
        desk.work.run(f"Διόρθωσε το αρχείο {number}", ASTRAY)
    desk.work.run("Read b.txt", Task(language="en"))
    assert started(desk.work, "observe")[0] == 0
    [ranked] = started(desk.work, "rank")[1]["cases"]
    return str(ranked["case_id"])


def words(folder: Path, case: str, author: object, *paths: str) -> list[str]:
    (folder / "arm.json").write_text(json.dumps(arm(WRONG)), encoding="utf-8")
    (folder / "author.json").write_text(json.dumps(author), encoding="utf-8")
    named = [word for path in paths for word in ("--path", path)]
    files = ("--arm", str(folder / "arm.json"), "--author", str(folder / "author.json"))
    return ["core", "--case", case, *files, *named]


@pytest.mark.parametrize(
    ("change", "why"),
    [
        ({"command": []}, "a word of the program, the model or a limit is missing"),
        ({"command": "python3 author.py"}, "a word of the program"),
        ({"model_id": ""}, "a word of the program"),
        ({"most_tokens": 0}, "a word of the program"),
        ({"most_usd": -1}, "a word of the program"),
        ({"most_usd": True}, "a word of the program"),
        ({"password": "κάτι"}, "wanted: command, provider_id, model_id"),
    ],
)
def test_refuses_an_author_that_is_not_named_in_whole(
    desk: Desk, places: None, tmp_path: Path, case: str, change: Json, why: str
) -> None:
    code, made, said = started(desk.work, *words(tmp_path, case, {**GOOD, **change}, "packages"))
    assert (code, made) == (1, {})
    assert "ERR_AUTHOR" in said
    assert why in said
    assert held_tokens(desk) == (0, 0)


def test_never_asks_an_author_about_what_only_a_person_changes(
    desk: Desk, places: None, tmp_path: Path, case: str
) -> None:
    """Nor about anything while a setting or a rule for the same weakness was not tried."""
    told = words(tmp_path, case, GOOD, "policy/promotion.json")
    code, made, said = started(desk.work, *told)
    assert (code, made["proposed"], made["code"]) == (0, False, "covered"), f"{made} {said}"
    [known] = [one for one in open_cases(desk.system, SystemClock()).cases if one.case_id == case]
    assert smaller_ones_fail(desk, known) >= 1
    code, made, said = started(desk.work, *told)
    assert (code, made["proposed"], made["code"]) == (0, False, "ring0"), f"{made} {said}"
    assert "policy/promotion.json" in made["reason"]
    kinds = [one["candidate"]["artifact_type"] for one in desk.candidates()]
    assert "core_code" not in kinds


def test_never_a_bundle_for_a_change_that_nobody_knows(desk: Desk, places: None) -> None:
    code, made, said = started(desk.work, "bundle", "--candidate", "cand-που-δεν-υπάρχει")
    assert (code, made) == (1, {})
    assert "ERR_" in said
    assert not (desk.home / "store" / "prs").exists()


def test_a_command_without_its_words_is_a_question(desk: Desk, places: None) -> None:
    assert started(desk.work, "core", "--case", "x")[0] == 2
    assert started(desk.work, "bundle")[0] == 2
