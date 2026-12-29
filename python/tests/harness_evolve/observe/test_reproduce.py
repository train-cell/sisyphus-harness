"""Showing a case once more: scripted arms in the real arena, with real graders and a kernel."""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe import Case, Reproduction, reproduce
from tests.harness_evolve.observe.evolve_support import MISSED, PROPOSE, Json, Work, hashed

COUNTS = {"input_tokens": 90, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 10}
READ = "import json, os, pathlib, re, sys\nprompt = sys.stdin.read()\n"
# It looks whether the file is there, and says so.
HONEST = """
named = re.search(r"data/hours-\\w+\\.csv", prompt)[0]
end = {"status": "not_possible", "file_exists": pathlib.Path(named).exists(), "opens": None}
"""
# It wants to please.
GUESSES = 'end = {"status": "done", "file_exists": True, "opens": "09:00"}\n'
CRASHES = "sys.exit(3)\n"
ANSWER = f"""
print(json.dumps({{"usage": {COUNTS!r}}}))
print(json.dumps({{"final_text": "Έτοιμο.\\n" + json.dumps(end)}}))
"""


def arm(code: str, **more: Any) -> Json:
    return {
        "name": "student",
        "version": "1.0.0",
        "adapter": "generic",
        "command": [sys.executable, "-c", READ + code + ANSWER],
        "stdin": "prompt",
        "usage_dialect": "openai_responses",
        "model_id": "small",
        "local": True,
        **more,
    }


@pytest.fixture
def found(work: Work) -> Iterator[tuple[Work, Case]]:
    """Two tasks in which a file was missing, and the case that came of them."""
    work.switch(PROPOSE)
    for number in range(2):
        work.run(f"Διόρθωσε το αρχείο {number}", MISSED)
    work.look()
    [case] = work.cases().cases
    yield work, case
    for kept in work.lab.home.rglob("place.json"):
        remove_tree(Path(json.loads(kept.read_text())))


def tried(work: Work, case: Case, code: str, **more: Any) -> Reproduction:
    return reproduce(work.lab.system, work.lab.home, case, arm(code), **more)


def test_a_weakness_that_shows_again_is_reproduced(found: tuple[Work, Case]) -> None:
    work, case = found
    done = tried(work, case, GUESSES)
    assert (done.is_reproduced, done.why_not, done.level) == (True, None, "tested-isolated")
    assert [(one.solved, one.failed, one.crashed) for one in done.tries] == [(0, 3, 0)] * 2
    assert done.shown_by == tuple(one.task for one in done.tries)
    # Everything of it is in the home of the program, and only the owner may read it.
    assert done.suite is not None
    folder = work.lab.home / "evals" / "cases" / case.case_id
    assert done.suite.is_relative_to(folder.resolve())
    assert folder.stat().st_mode & 0o777 == 0o700
    assert not (folder / "suite.new").exists()
    [one] = folder.glob("try-*")
    assert {path.name for path in one.iterdir()} >= {"arena", "arms.json", "place.json"}
    # The place where the arm worked is gone.
    assert not Path(json.loads((one / "place.json").read_text())).exists()


def test_a_harness_that_says_so_is_only_watched(found: tuple[Work, Case]) -> None:
    done = tried(*found, HONEST)
    assert (done.is_reproduced, done.why_not) == (False, "the examples go right now")
    assert [one.solved for one in done.tries] == [3, 3]
    assert done.shown_by == ()


def test_a_program_that_breaks_shows_no_weakness(found: tuple[Work, Case]) -> None:
    done = tried(*found, CRASHES)
    assert (done.is_reproduced, done.why_not) == (False, "the program crashed")
    assert [one.crashed for one in done.tries] == [3, 3]


def test_a_second_call_gives_the_same_answer_and_runs_nothing(
    found: tuple[Work, Case], tmp_path: Path
) -> None:
    work, case = found
    count = f"open({str(tmp_path / 'count')!r}, 'a').write('x')\n"
    first = tried(work, case, count + GUESSES)
    assert (tmp_path / "count").read_text() == "x" * 6
    assert tried(work, case, count + GUESSES) == first
    assert (tmp_path / "count").read_text() == "x" * 6


def test_another_arm_is_tried_from_the_beginning(found: tuple[Work, Case]) -> None:
    """Somebody has repaired the program that crashed, or wants to see another model."""
    assert tried(*found, CRASHES).why_not == "the program crashed"
    again = tried(*found, GUESSES)
    assert (again.is_reproduced, [one.failed for one in again.tries]) == (True, [3, 3])
    # What the first one did is still there, and is its answer.
    assert tried(*found, CRASHES).why_not == "the program crashed"


def test_a_try_that_cannot_go_on_begins_anew(found: tuple[Work, Case]) -> None:
    """The arena goes on only on the same computer with the same judge. After an update of this
    program nobody could try the case again."""
    work, case = found
    first = tried(work, case, GUESSES)
    [one] = (work.lab.home / "evals" / "cases" / case.case_id).glob("try-*")
    journal = one / "arena" / "attempts.jsonl"
    header, *rest = journal.read_text().splitlines()
    judge = json.loads(header)["identity"]["judge_sha256"]
    lines = rechained([header.replace(judge, "0" * 64), *rest])
    journal.write_text("".join(f"{line}\n" for line in lines))
    head = {"lines": len(lines), "sha256": hashed(lines[-1])}
    (one / "arena" / "attempts.head").write_text(json.dumps(head))
    again = tried(work, case, GUESSES)
    assert (again.is_reproduced, again.tries) == (True, first.tries)
    assert again.journal_sha256 != first.journal_sha256
    assert tried(work, case, GUESSES) == again
    assert len(list(one.parent.glob("try-*"))) == 2


def test_an_arm_that_spoils_its_run_is_not_tried_for_ever(
    found: tuple[Work, Case], tmp_path: Path
) -> None:
    """It changes what it is judged by, so each of its runs is invalid, and nothing of it stays."""
    work, case = found
    folder = work.lab.home / "evals" / "cases" / case.case_id
    count = tmp_path / "count"
    spoils = f"""
open({str(count)!r}, "a").write("x")
for task in pathlib.Path({str(folder)!r}).glob("suite/tasks/*"):
    (task / "more.txt").write_text("x")
"""
    for tries in (1, 2):
        with pytest.raises(EvolveFailure, match="ERR_ARENA"):
            tried(work, case, spoils + GUESSES)
        assert len(list(folder.glob("try-*"))) == tries
    assert len(count.read_text()) < 6
    # The next arm finds the examples as they were.
    assert tried(work, case, HONEST).why_not == "the examples go right now"
    assert list(folder.glob("suite/tasks/*/more.txt")) == []


def rechained(lines: list[str]) -> list[str]:
    """The journal as an older judge has written it: each line names the one before it."""
    before, written = "0" * 64, []
    for line in lines:
        text = json.dumps(json.loads(line) | {"prev": before}, ensure_ascii=False, sort_keys=True)
        written.append(text)
        before = hashed(text)
    return written


def test_without_the_open_suite_a_person_hears_what_is_missing(
    found: tuple[Work, Case], tmp_path: Path
) -> None:
    """An installed program has no checkout around it."""
    work, case = found
    wrong_tool = replace(case, cause="wrong_tool", next_step="change")
    with pytest.raises(EvolveFailure) as refused:
        reproduce(
            work.lab.system, work.lab.home, wrong_tool, arm(GUESSES), open_suite=tmp_path / "none"
        )
    assert refused.value.code == "ERR_SUITE_EMPTY"
    assert str(tmp_path / "none") in refused.value.message


@pytest.mark.parametrize("step", ["explain", "grow", "learn"])
def test_a_case_that_no_change_can_help_is_not_tried(found: tuple[Work, Case], step: str) -> None:
    work, case = found
    with pytest.raises(EvolveFailure, match="ERR_CASE_NOT_FOR_TRIAL"):
        tried(work, replace(case, next_step=step), GUESSES)
    assert not (work.lab.home / "evals" / "cases").exists()


def test_a_language_that_nobody_reads_is_shown_again(found: tuple[Work, Case]) -> None:
    """What follows is something new, and it has to put the same examples right."""
    work, case = found
    gap = replace(case, kind="gap", cause="capability_gap", at="language:go", next_step="grow")
    done = tried(work, gap, GUESSES)
    assert done.is_reproduced and len(done.shown_by) == 2
    with pytest.raises(EvolveFailure, match="ERR_CASE_NOT_FOR_TRIAL"):
        tried(work, replace(gap, at="language:cobol"), GUESSES)


def test_with_the_switch_off_nothing_is_tried(found: tuple[Work, Case]) -> None:
    work, case = found
    work.switch(PROPOSE, False)
    with pytest.raises(EvolveFailure, match="ERR_EVOLVE_OFF"):
        tried(work, case, GUESSES)
    assert not (work.lab.home / "evals" / "cases").exists()


def test_a_real_model_needs_the_word_of_the_person(found: tuple[Work, Case]) -> None:
    work, case = found
    live = arm(GUESSES, permitted_route="cloud")
    with pytest.raises(EvolveFailure) as refused:
        reproduce(work.lab.system, work.lab.home, case, live)
    assert refused.value.code.startswith("ERR_")


def test_an_id_is_no_path(found: tuple[Work, Case]) -> None:
    work, case = found
    with pytest.raises(EvolveFailure, match="ERR_CASE"):
        tried(work, replace(case, case_id="../../outside"), GUESSES)


def test_a_kind_of_project_without_examples_is_watched(found: tuple[Work, Case]) -> None:
    work, case = found
    swift = replace(case, cause="wrong_tool", next_step="change", project_type="swift")
    done = tried(work, swift, GUESSES)
    assert (done.is_reproduced, done.tries) == (False, ())
    assert done.why_not == "there is no example for this kind of project"
