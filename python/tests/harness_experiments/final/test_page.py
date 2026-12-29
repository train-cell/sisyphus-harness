"""What the page says about each point of the plan (card M8.4, plan §1.2, §1.3, §4, §11, H8, H11).
The expected values are worked out here from the stored files and from the plan, in another way than
the page does it, or they are typed from a look at the files."""

from __future__ import annotations

import json
import re
import shlex
from pathlib import Path

import pytest
from harness_eval.report.__main__ import _parser as record_parser
from harness_experiments.__main__ import _parser as experiments_parser
from harness_experiments.final import repeat
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.__main__ import _parser as pilot_parser
from harness_experiments.result import load
from harness_protocol.brand_generated import COMMAND
from tests.harness_experiments.final.reading import by_name, rows, section

RECORDED = ROOT / "evals/experiments/recorded"
TARGETS = "The targets of the plan"
COMPARISONS = "Comparisons with their bounds"


def test_every_target_of_1_2_has_its_word_and_its_reason(page: str) -> None:
    """Nothing is reached: a few pairs prove nothing, and no experiment judges time against the
    program with everything off."""
    found = rows(section(page, TARGETS))
    assert [cells[2] for cells in found] == [
        "pending",
        "undecided",
        "pending",
        "not measured",
        "pending",
        "undecided",
    ]
    assert all(cells[3] for cells in found)
    tokens, time, greek = found[1][3], found[3][3], found[5][3]
    # 125 pairs in 29 families are the least of §11.4. E1 and E2 have 15 pairs in 5 families.
    assert "15 of at least 125 pairs, so 110 are missing" in tokens
    assert "5 of at least 29 families, so 24 are missing" in tokens
    assert "E5 compares ways of working that all have a feature switched on" in time
    # E2 has two Greek tasks with a twin, three times each.
    assert "2 Greek tasks with an English twin, 6 pairs of runs" in greek
    assert "it needs 119 more pairs and 27 more twins" in greek
    assert "no gap" not in greek and "reached" not in " ".join(cells[2] for cells in found)


def test_the_two_release_tests_are_pending(page: str) -> None:
    found = rows(section(page, "The two release tests"))
    assert [cells[0].split(":")[0] for cells in found] == ["Portable", "Useful"]
    assert all(cells[2] == "pending" for cells in found)


def test_each_experiment_has_a_row_with_its_end_and_what_it_is_compared_with(page: str) -> None:
    found = by_name(section(page, "Experiments (§11.6)").split("### ")[0])
    assert list(found) == ["E1", "E2", "E3", "E4", "E5", "E6"]
    assert all("undecided" in found[name][4] for name in ("E1", "E2", "E3", "E4", "E5"))
    assert found["E6"][4] == "run on replay; all 5 parts ended as the plan wants"
    for name in ("E1", "E2", "E3", "E4"):
        assert found[name][3].startswith("every feature off: "), name
    assert found["E5"][3].startswith("with `orchestration.parallel` on: ")


def test_each_story_of_e6_shows_the_end_that_it_had_to_have(page: str) -> None:
    text = section(page, "Experiments (§11.6)").split("### E6 in detail")[1]
    stored = json.loads((RECORDED / "e6.json").read_text(encoding="utf-8"))["parts"]
    found = by_name(text)
    assert set(found) == {part["title"] for part in stored.values()} and len(found) == 5
    for part in stored.values():
        cells = found[part["title"]]
        assert part["got"]["status"].replace("_", " ") in cells[2]
        assert cells[1] == cells[2] and cells[3] == "yes"


def test_every_scenario_of_the_plan_has_a_row_and_none_is_run_because_a_file_is_there(
    page: str,
) -> None:
    """§11.5 has twelve and Appendix J5 five more."""
    plan = (ROOT / "docs/PLAN.md").read_text(encoding="utf-8")
    wanted = {
        name: milestone
        for name, milestone in re.findall(
            r"^\| \*\*([ABG]\d) · [^|]*\| (M\d) \|", plan, flags=re.MULTILINE
        )
    }
    assert len(wanted) == 17
    found = by_name(section(page, "Scenarios"))
    assert {name: cells[1] for name, cells in found.items()} == wanted
    states = {name: cells[3] for name, cells in found.items()}
    for name in ("A1", "A2", "A4", "G1"):
        assert states[name] == "run on replay, and it ended as the plan wants"
    for name in ("A5", "A6", "A7", "A8", "G3"):
        assert states[name] == "shown by tests"
    for name in ("B1", "B2", "B3", "B4", "G2"):
        assert states[name].startswith("run on replay, and it ended as the plan wants")
    for name in ("A3", "A9", "G4"):
        assert states[name] == "not run yet"
        assert "expected from" in found[name][4]


def test_each_candidate_shows_its_bounds_pairs_families_and_the_noise_band(page: str) -> None:
    found = by_name(section(page, COMPARISONS), 2)
    e1 = found["E1 `input-check`"]
    assert e1[3] == "+0.0 (-45.2 to +45.2)"
    assert e1[4] == "0.837 (0.104 to 7.624)"
    assert e1[7:10] == ["15", "5", "0, 0, 5"]
    assert "Arena `equal`" in found and "Arena `cheaper`" in found
    noise = rows(section(page, "Noise"))
    assert [cells[0] for cells in noise] == ["E1", "E2", "E3", "E4", "E5", "Arena"]


def test_the_page_agrees_with_the_experiment_report_for_e1(page: str) -> None:
    experiments = (ROOT / "docs/EXPERIMENTS.md").read_text(encoding="utf-8")
    assert "| tokens for each solved task, ratio | 0.837 | 0.104 | 7.624 |" in experiments
    assert "0.837 (0.104 to 7.624)" in page


def test_a_result_that_is_no_win_stays_with_one_reason_and_the_page_with_all_of_them(
    page: str,
) -> None:
    found = by_name(section(page, COMPARISONS), 2)
    assert found["E2 `search`"][2] == "undecided"
    assert found["E2 `search`"][10].endswith("needs 125 (the first of 6)")
    worse = found["Arena `worse`"]
    assert worse[2] == "no win"
    assert worse[10] == "at least 19.4 points fewer are solved (the first of 9)"
    # A table with whole lists in one cell is what nobody could read.
    assert max(len(cells[10]) for cells in found.values()) < 160
    text = section(page, COMPARISONS)
    assert "docs/EXPERIMENTS.md" in text and "docs/BENCHMARKS.md" in text


def test_every_reason_of_the_judge_stands_on_the_page_that_is_named() -> None:
    experiments = (ROOT / "docs/EXPERIMENTS.md").read_text(encoding="utf-8")
    for name in ("e1", "e2", "e3", "e4", "e5"):
        result = load(RECORDED / f"{name}.json")
        for candidate in result.role("candidate"):
            reasons = result.verdict(candidate)[1]
            assert reasons
            for reason in reasons:
                assert f"- {reason}" in experiments, reason


def test_every_measure_of_the_plan_has_a_place_or_a_reason(page: str) -> None:
    plan = (ROOT / "docs/PLAN.md").read_text(encoding="utf-8")
    line = re.search(r"^- Metrics: (.*)\.$", plan, flags=re.MULTILINE)
    assert line is not None
    found = rows(section(page, "What is measured, and what is not"))
    assert [cells[0].lower() for cells in found] == line.group(1).split(", ")
    for name, place, words in found:
        assert len(words) > 20, name
        if place != "**not recorded**" and not place.startswith("E1"):
            assert place in page.replace(f"| {place} |", ""), f"{name}: nothing is called {place}"
    nothing = [cells[0] for cells in found if cells[1] == "**not recorded**"]
    assert nothing == ["Tool errors", "Time to first token", "Human corrections"]
    # E5 counts who waits in the line of the model: only four agents at once do.
    assert "E5 `four` 211 ms" in by_name(section(page, "What is measured"))["Queue time"][2]


def test_the_page_names_the_splits_and_what_e6_did_with_the_hidden_ones(page: str) -> None:
    splits = by_name(section(page, "Which tasks were used"))
    digest = "3ed39a7e17730cecbe5e3121f6d5de5b0c56e6003c900327ca73ec00a19d7928"
    assert digest in splits["Development"][2]
    for name in ("Private validation", "Sealed confirmation"):
        assert splits[name][1].startswith("outside the checkout")
        assert splits[name][2] == "E6, “A change that helps”: passed"
        assert splits[name][3] == "run on replay; for a real model it is pending"


def test_the_whole_cost_of_a_candidate_has_its_evaluation_and_what_was_made_before(
    page: str,
) -> None:
    """H8: worked out again from the stored attempts. E3 has a preparation of its own, and two
    candidates share the evaluation of E5."""
    found = by_name(section(page, "What a trial can show"), 2)
    for name, candidate, sharing in (("e3", "by-kind", 1), ("e5", "four", 2)):
        stored = json.loads((RECORDED / f"{name}.json").read_text(encoding="utf-8"))
        roles = {arm: value["role"] for arm, value in stored["settings"]["arms"].items()}
        own = other = 0.0
        solved = 0
        for values in stored["attempts"]:
            item = dict(zip(stored["columns"], values, strict=True))
            usd = item["usd"]
            if item["part"] != "main" or roles[item["arm"]] == "noise":
                other += usd
            elif item["arm"] == candidate:
                own += usd
                solved += item["outcome"] == "solved"
        before = (stored["preparation"] or {"usd": 0.0})["usd"]
        whole = own + other / sharing + before
        cells = found[f"{name.upper()} `{candidate}`"]
        assert cells[7:] == [
            f"{value:.4f}" for value in (own, other / sharing, before, whole, whole / solved)
        ]
    assert float(found["E3 `by-kind`"][9]) > 0


def test_the_trial_counts_say_that_a_small_study_explores_only(page: str) -> None:
    found = rows(section(page, "What a trial can show"))
    assert len(found) == 7
    assert {cells[6] for cells in found} == {"exploration only: too few pairs or families"}


def test_the_page_says_what_the_all_in_money_leaves_out(page: str) -> None:
    text = section(page, "Open")
    assert "The all-in money has no indexing and no background work" in text
    assert f"`{COMMAND} evolve costs`" in text


def test_every_stored_file_has_a_command_that_makes_it_again_and_its_time(page: str) -> None:
    found = rows(section(page, "How to repeat it"))
    places = " ".join(cells[0] for cells in found)
    for path in ("e1.json", "e5.json", "e6.json", "suite-a.json", "g1.json", "speed.json"):
        assert path in places
    assert "prompt-size.txt" in places
    assert "evals/dev/arms/recorded" in places
    times = [cells[2] for cells in found]
    assert times[0] == "16 minutes from the first attempt to the last one"
    growth = next(cells for cells in found if "g1.json" in cells[0])
    assert growth[2].endswith(" minutes, one trial after the other")
    speed = next(cells for cells in found if "speed.json" in cells[0])
    prompt = next(cells for cells in found if "prompt-size.txt" in cells[0])
    assert speed[2] == prompt[2] == "the file does not keep it"


@pytest.mark.parametrize(
    ("commands", "parser"),
    [
        (repeat.EXPERIMENTS, experiments_parser),
        (repeat.PILOT, pilot_parser),
        (repeat.GROWTH, pilot_parser),
        (repeat.RECORD, record_parser),
    ],
)
def test_the_commands_of_the_page_are_commands_of_the_program(
    commands: tuple[str, ...], parser: object
) -> None:
    for command in commands:
        words = shlex.split(re.sub(r"<[^>]*>", "somewhere", command))
        assert words[:2] == [".venv/bin/python", "-m"]
        parser().parse_args(words[3:])  # type: ignore[operator]


def test_the_other_commands_name_programs_that_are_there() -> None:
    from harness_experiments.final.speed import PROMPT_COMMAND, SPEED_COMMANDS

    for command in (SPEED_COMMANDS[1], PROMPT_COMMAND):
        words = [word for word in shlex.split(command) if "/" in word]
        assert all((ROOT / word).exists() for word in words) and words
    for name in re.findall(r"-p (\S+)", SPEED_COMMANDS[0]):
        assert (ROOT / "crates" / name / "Cargo.toml").is_file()


def test_the_page_names_the_other_pages_and_each_is_there(page: str) -> None:
    found = re.findall(r"`(docs/[^`]+)`", section(page, "Other pages"))
    assert "docs/PILOT.md" in found and "docs/EXPERIMENTS.md" in found
    assert all((ROOT / Path(name)).is_file() for name in found)


def test_a_missing_number_or_file_is_never_filled_with_zero(page: str) -> None:
    found = by_name(section(page, COMPARISONS), 2)
    # The Arena record claims nothing about time.
    assert found["Arena `equal`"][6] == "unknown"
    assert by_name(section(page, "Noise"))["Arena"][4] == "unknown"
    prompt = by_name(section(page, "Prompt size"))
    assert prompt["read"][2:] == ["in the sum", ""]
