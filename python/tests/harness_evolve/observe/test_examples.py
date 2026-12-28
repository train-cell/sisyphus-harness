"""The made-up tasks of a case. The graders judge them with their own good and bad answers."""

from __future__ import annotations

import json
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import report, self_test
from harness_eval.graders.spec import load_task
from harness_evolve.observe import CAUSES, Case
from harness_evolve.observe.examples import (
    FAMILIES,
    LANGUAGES,
    OF_THE_SUITE,
    drafts_for,
    tasks_for,
)
from harness_evolve.suites import OPEN_SUITE
from tests.harness_protocol.client_support import kernel_binary

ROOT = Path(__file__).resolve().parents[4]
CASE = Case(
    case_id="case-" + "0a" * 16,
    kind="failure",
    cause="missing_input",
    at="read",
    model_id="small",
    project_type="python",
    language="el",
    next_step="check_input",
    occasions=(),
    independent=2,
    of_tasks=2,
    slowed=0,
)


# A language that the index does not read is a gap, and each one has a family of its own.
EVERY = (*FAMILIES, *(f"language:{name}" for name in LANGUAGES))


def of(cause: str) -> Case:
    if ":" not in cause:
        return replace(CASE, cause=cause)
    gap = replace(CASE, kind="gap", cause="capability_gap", at=cause, next_step="grow")
    return replace(gap, model_id=None, project_type=None)


def test_every_made_up_task_is_judged_rightly(tmp_path: Path) -> None:
    """The right answer passes, and each of the wrong ones is refused for its own reason."""
    folders = []
    for cause in EVERY:
        for number in range(3):
            case = replace(of(cause), case_id=f"case-{number:032x}", language=None)
            drafts = drafts_for(case)
            assert [draft["request_language"] for draft in drafts] == ["el", "en"]
            for draft in drafts:
                folder = tmp_path / cause / str(number) / draft["id"]
                write_task(folder, draft)
                folders.append(folder)
    trials = self_test([load_task(folder) for folder in folders])
    assert len(trials) == 6 * len(EVERY)
    assert [report(trial) for trial in trials if not trial.passed] == []


@pytest.mark.parametrize("cause", EVERY)
@pytest.mark.parametrize("language", ["el", "en"])
def test_the_examples_are_in_the_language_of_the_person(cause: str, language: str) -> None:
    case = replace(of(cause), language=language)
    first, second = drafts_for(case)
    assert {first["request_language"], second["request_language"]} == {language}
    assert first["repo"] != second["repo"]
    assert drafts_for(case) == [first, second]
    assert drafts_for(replace(case, case_id="case-" + "1b" * 16)) != [first, second]


def test_the_long_handover_is_long() -> None:
    [draft, _] = drafts_for(replace(CASE, cause="context_loss"))
    handover, _, asked = draft["prompt"].partition("\n---\n")
    assert len(handover) > 20 * len(asked.split("\n\n")[0])


def test_other_causes_take_tasks_of_the_open_suite() -> None:
    for cause in sorted(OF_THE_SUITE):
        case = replace(CASE, cause=cause)
        assert drafts_for(case) == []
        found = tasks_for(case, OPEN_SUITE)
        assert [task.spec.code_language for task in found] == ["python", "python"]
        assert found[0].spec.request_language == "el"
    rust = replace(CASE, cause="wrong_tool", project_type="rust", language="en")
    assert tasks_for(rust, OPEN_SUITE)[0].spec.request_language == "en"
    # Nobody has written a task for this kind of project.
    assert tasks_for(replace(rust, project_type="swift"), OPEN_SUITE) == []


def test_every_cause_that_can_be_tried_has_examples() -> None:
    never = {"unknown", "permission_denied", "capability_gap"}
    assert set(CAUSES) - never == set(FAMILIES) | OF_THE_SUITE
    for cause in never:
        case = replace(CASE, cause=cause)
        assert drafts_for(case) == [] == tasks_for(case, OPEN_SUITE)


def test_the_example_of_a_language_is_a_project_in_it() -> None:
    [first, second] = drafts_for(of("language:go"))
    for draft in (first, second):
        code = [path for path in draft["repo"] if path.endswith(".go")]
        assert len(code) >= 4 and "go.mod" in draft["repo"]
    # Nobody has written one for these, so a gap in them is only watched.
    for name in ("cobol", "none", ""):
        assert drafts_for(of(f"language:{name}")) == []


@pytest.mark.parametrize("name", LANGUAGES)
def test_who_reads_the_language_knows_the_answer(name: str, tmp_path: Path) -> None:
    """The index of the program as it is now finds what the example asks for, and nothing else. So
    a harness with it can do the task, whatever it knows about the language."""
    [draft, _] = drafts_for(of(f"language:{name}"))
    write_task(tmp_path / "task", draft)
    assert {"direct", "behind", "test"} < set(draft["answer"])
    place = tmp_path / "task" / "repo"
    [changed] = {one["edit"][0]["path"] for one in draft["bad"] if one.get("edit")}
    question = json.dumps({"op": "impact", "paths": [changed], "hops": 2}) + "\n"
    program = kernel_binary().with_name("harness-code")
    done = subprocess.run(
        [program, "."], cwd=place, input=question, capture_output=True, text=True, check=True
    )
    found = json.loads(done.stdout)["ok"]
    assert found["is_complete"], found
    right = draft["answer"]
    callers = {(one["symbol"], one["hop"]) for one in found["callers"]}
    assert callers == {(*right["direct"], 1), (*right["behind"], 2)}
    assert [one["path"] for one in found["tests"]] == right["test"]


def test_no_family_belongs_to_a_split_that_judges() -> None:
    names = {str(drafts_for(of(cause))[0]["family"]) for cause in EVERY}
    assert len(names) == len(EVERY)
    generator = ROOT / "evals" / "generator"
    for split in ("families_private.py", "families_sealed.py"):
        text = (generator / split).read_text(encoding="utf-8")
        assert [name for name in names if name in text] == []
