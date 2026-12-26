"""What a new tool pack puts right (plan §10.7, §11.4): its own positive cases, as tasks that the
graders judge with right and wrong answers of their own."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from harness_eval.gate.policy import load as load_policy
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import report, self_test
from harness_eval.graders.spec import load_task
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow.plugin import pack_of
from harness_evolve.prove.ability import EXAMPLES, are_named_in, drafts_of, task_ids
from harness_evolve.prove.prover import _examples_in
from tests.harness_evolve.grow.grow_support import (
    CAPABILITY,
    POSITIVE,
    cases_json,
    played_files,
    played_text,
)

CASE = "wish-" + "0a" * 12


def files(**other: str) -> dict[str, bytes]:
    return {name: text.encode() for name, text in played_files(**other).items()}


def named(*tasks: str) -> dict[str, Any]:
    return {"expected_fixes": [{"task_id": task, "outcome": "it is right"} for task in tasks]}


def test_there_are_as_many_examples_as_the_gate_wants() -> None:
    assert load_policy().benefit.examples == EXAMPLES
    ids = [task for task, _ in task_ids(CASE, files())]
    assert ids == [f"{CASE}-{number}" for number in range(1, EXAMPLES + 1)]


def test_each_example_is_judged_rightly_by_the_graders(tmp_path: Path) -> None:
    """The right answer passes, and each of the wrong ones is refused for its own reason."""
    drafts = drafts_of(CASE, files())
    assert [one["request_language"] for one in drafts] == ["en", "el"] * 6
    folders = []
    for draft in drafts:
        folder = tmp_path / draft["id"]
        write_task(folder, draft)
        folders.append(folder)
    trials = self_test([load_task(folder) for folder in folders])
    assert len(trials) == EXAMPLES
    assert [report(trial) for trial in trials if not trial.passed] == []


def test_an_example_shows_the_form_with_another_answer_and_does_not_tell_its_own() -> None:
    for draft, (_, one) in zip(drafts_of(CASE, files()), task_ids(CASE, files()), strict=True):
        right = json.dumps(one["answer"], ensure_ascii=False)
        assert right not in draft["prompt"]
        assert json.dumps(one["input"]["args"], ensure_ascii=False) in draft["prompt"]
        # Nothing tells the harness which tool it should take.
        assert CAPABILITY not in draft["prompt"]


@pytest.mark.parametrize(
    ("first", "second", "are_different"),
    [
        (1, True, True),
        (0, False, True),
        ({"a": 1}, {"a": True}, True),
        ("one", "two", True),
        ("one", "one ", False),
        ("\u00e9", "e\u0301", False),
        ("docs/a.md", "./docs/a.md", False),
    ],
)
def test_two_answers_are_different_when_the_graders_tell_them_apart(
    tmp_path: Path, first: Any, second: Any, are_different: bool
) -> None:
    """A pack is taken with exactly the answers that its trial can be made of. Python says that 1 is
    True, and the graders say that a space at the end changes nothing: the graders are right."""
    positive = tuple(
        (name, given, (first, second)[number % 2])
        for number, (name, given, _) in enumerate(POSITIVE)
    )
    cases = cases_json(positive=positive)
    if not are_different:
        with pytest.raises(EvolveFailure, match="different answers"):
            pack_of(played_text(cases=cases))
        return
    pack_of(played_text(cases=cases))
    drafts = drafts_of(CASE, files(cases=cases))
    assert len(drafts) == EXAMPLES
    folder = tmp_path / drafts[0]["id"]
    write_task(folder, drafts[0])
    [trial] = self_test([load_task(folder)])
    assert trial.passed, report(trial)


def test_every_tool_has_its_share_and_the_same_input_counts_once() -> None:
    def case(name: str, tool: str, number: int) -> dict[str, Any]:
        given = {"tool": tool, "args": {"n": number}}
        return {"case_id": name, "input": given, "answer": {"result": number}}

    positive = [case(f"a-{n}", "first", n) for n in range(14)]
    positive += [case("a-twice", "first", 0)] + [case(f"b-{n}", "second", n) for n in range(3)]
    kept = files(cases=json.dumps({"negative": [], "positive": positive}))
    tools = [one["input"]["tool"] for _, one in task_ids(CASE, kept)]
    assert tools == ["first", "second"] * 3 + ["first"] * 6
    inputs = [json.dumps(one["input"]) for _, one in task_ids(CASE, kept)]
    assert len(set(inputs)) == EXAMPLES


def test_only_a_proposal_that_names_the_examples_of_its_own_pack_puts_them_right() -> None:
    kept = files()
    assert are_named_in(named(f"{CASE}-1", f"{CASE}-12"), CASE, kept)
    assert not are_named_in(named(), CASE, kept)
    assert not are_named_in(named(f"{CASE}-1", "task-of-somebody"), CASE, kept)
    assert not are_named_in(named(f"{CASE}-13"), CASE, kept)
    assert not are_named_in(named(f"{CASE}-1"), "case-other", kept)
    without = {name: text for name, text in kept.items() if name != "cases.json"}
    assert not are_named_in(named(f"{CASE}-1"), CASE, without)


def test_only_a_new_part_is_tried_by_its_own_examples() -> None:
    """Its own examples open the gate for a new part alone. The second version of a pack would do
    them as the first one did, and whoever has a pack changed could write easier ones."""

    def kept(baseline: str | None, contract: dict[str, Any]) -> dict[str, Any]:
        candidate = {"cluster_id": CASE, "baseline_sha256": baseline}
        return {"candidate": candidate, "contract": contract}

    ours = named(*(task for task, _ in task_ids(CASE, files())))
    assert len(_examples_in(kept(None, ours), files())) == EXAMPLES
    assert _examples_in(kept("0a" * 32, ours), files()) == []
    assert _examples_in(kept(None, named("task-of-somebody")), files()) == []
