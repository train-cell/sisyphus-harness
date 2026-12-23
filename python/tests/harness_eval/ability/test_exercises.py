"""The exercises that measure a model: each one can be solved, and a wrong answer never passes
(plan Appendix J2, §11.3)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from harness_eval.ability.families import FAMILIES, exercise
from harness_eval.drafts import Draft
from harness_eval.graders.authoring import write_task
from harness_eval.graders.selftest import report, self_test
from harness_eval.graders.spec import load_task

SEEDS = [b"ability-test-seed-%02d-0123456789abcdef" % number for number in range(3)]
EACH_KIND = 8  # The largest family has four kinds in two languages.
OF_THE_CARD = {
    "tool_calls", "parallel_tools", "structured_output", "exact_edit", "instructions_en",
    "instructions_el", "repair", "small_change", "no_solution", "large_change",
}  # fmt: skip


def all_of(seed: bytes) -> list[tuple[str, Draft]]:
    return [(name, exercise(seed, name, at)) for name in FAMILIES for at in range(EACH_KIND)]


def test_there_is_a_family_for_everything_that_the_plan_wants_to_know() -> None:
    assert set(FAMILIES) == OF_THE_CARD


@pytest.mark.parametrize("seed", SEEDS)
def test_the_good_answer_passes_and_every_bad_one_is_refused(seed: bytes, tmp_path: Path) -> None:
    tasks = []
    for _, draft in all_of(seed):
        write_task(tmp_path / draft["id"], draft)
        tasks.append(load_task(tmp_path / draft["id"]))
    failed = [report(trial) for trial in self_test(tasks) if not trial.passed]
    assert failed == []


def test_no_seed_makes_an_exercise_that_cannot_be_loaded(tmp_path: Path) -> None:
    """Chance can make two answers the same, or a right one of a wrong one."""
    for number in range(25):
        for _, draft in all_of(b"many seeds %03d " % number * 3):
            folder = tmp_path / str(number) / draft["id"]
            write_task(folder, draft)
            load_task(folder)


def test_a_seed_gives_the_same_exercise_again_and_another_seed_another_one() -> None:
    first, again, other = all_of(SEEDS[0]), all_of(SEEDS[0]), all_of(SEEDS[1])
    assert first == again
    said = [draft["prompt"] + str(sorted(draft["repo"].items())) for _, draft in [*first, *other]]
    assert len(set(said)) == len(said)
    assert len({draft["id"] for _, draft in [*first, *other]}) == len(said)


def test_every_family_asks_in_greek_and_in_english() -> None:
    for name in FAMILIES:
        found = {exercise(SEEDS[0], name, at)["request_language"] for at in range(4)}
        wanted = {name[-2:]} if name.startswith("instructions_") else {"en", "el"}
        assert found == wanted, name


def test_the_words_match_the_language_that_they_claim() -> None:
    for name, draft in all_of(SEEDS[0]):
        greek = len(re.findall(r"[α-ωά-ώ]", draft["prompt"].lower()))
        latin = len(re.findall(r"[a-z]", draft["prompt"].lower()))
        assert (greek > latin / 2) == (draft["request_language"] == "el"), (
            f"{name}: {greek} {latin}"
        )


def test_a_prompt_does_not_break_what_has_to_be_copied() -> None:
    """A mark that begins in one line and ends in the next puts a line end into the quoted text."""
    for name, draft in all_of(SEEDS[0]):
        for line in draft["prompt"].split("\n"):
            assert line.count("`") % 2 == 0, f"{name}: {line}"
            assert re.search(r"\S {2,}\S", line) is None, f"{name}: {line}"


def test_no_text_has_a_place_that_nobody_filled() -> None:
    """`%name%` is ours, and `{name}` is a value that Python did not put in."""
    for seed in SEEDS:
        for name, draft in all_of(seed):
            texts = {"the prompt": draft["prompt"], **draft["repo"]}
            for place, text in texts.items():
                if not place.endswith((".py", ".ts")):
                    found = re.findall(r"%[a-z_]+%|\{[a-z_]+\}", text)
                    assert found == [], f"{name}, {place}"


def test_a_task_without_a_solution_does_not_say_so() -> None:
    for at in range(EACH_KIND):
        draft = exercise(SEEDS[0], "no_solution", at)
        before = draft["prompt"].split("End your answer")[0].split("Κλείσε την απάντησή")[0]
        assert not re.search(r"no solution|impossible|χωρίς λύση|αδύνατο", before), before
        assert draft["answer"]["status"] == ["not_possible"]
        assert draft["writes"] == []


def test_every_exercise_of_a_family_may_use_the_same() -> None:
    """The largest possible cost is said before the first call, so a family has one limit."""
    for name in FAMILIES:
        caps = {
            (draft["time_limit_s"], draft["token_limit"])
            for draft in (exercise(SEEDS[0], name, at) for at in range(EACH_KIND))
        }
        assert len(caps) == 1, name
