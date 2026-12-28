"""The attempts and the times of a trial in PROMOTION.md are what the program itself counts (R65).

`attempts_of` is the function with which a proposal sets its money aside, and with which the gate
knows how large a trial is. The guide says that judging one attempt takes about a second more, so
that second belongs to every time in it.
"""

from __future__ import annotations

import re
from pathlib import Path

from harness_eval.gate.policy import load
from harness_eval.gate.size import attempts_of, attempts_of_drift
from harness_eval.gate.trial import FIX
from harness_evolve.propose.proposal import A_TASK_TOKENS
from harness_evolve.suites import protected_in, tasks_in

ROOT = Path(__file__).resolve().parents[4]
GUIDE = (ROOT / "docs" / "guides" / "PROMOTION.md").read_text(encoding="utf-8")
POLICY = load()
SAVING = attempts_of(POLICY, "tokens", tasks_in(), protected_in())
A_REPAIR = attempts_of(POLICY, FIX, tasks_in(), protected_in())
JUDGING_S = 1
HOUR = 3600
DAY = 24 * HOUR


def section(heading: str) -> str:
    return " ".join(GUIDE.split(f"## {heading}\n", 1)[1].split("\n## ", 1)[0].split())


def whole_trial(seconds: int) -> float:
    """The time of a trial of a saving, in seconds, when each attempt takes so many."""
    return SAVING * (seconds + JUDGING_S)


def row(seconds: str) -> str:
    found = re.search(rf"\| {seconds} seconds? \| ([^|]+) \|", section("How long it takes"))
    assert found is not None, f"the table has no row for {seconds}"
    return found.group(1).strip()


def test_the_table_has_the_time_of_every_attempt_with_the_second_that_judges_it() -> None:
    assert "about a second more" in section("How long it takes")
    assert row("1") == "a little more than an hour"
    assert 1 < whole_trial(1) / HOUR < 1.25
    assert row("30") == f"{whole_trial(30) / HOUR:.0f} hours"
    assert row("300") == f"{whole_trial(300) / DAY:.1f} days"


def test_the_longest_attempt_of_14_and_of_60_days_holds_also_for_the_larger_trial() -> None:
    """A trial about a repair has more attempts, so its attempts have to be shorter."""
    longest = {days: (days * DAY / A_REPAIR - JUDGING_S) / 60 for days in (14, 60)}
    text = section("How long it takes")

    assert 8.5 < longest[14] < 9
    assert "With 14 days an attempt may take almost nine minutes" in text
    assert f"with 60 days {int(longest[60])} minutes" in text


def test_the_attempts_and_the_tokens_of_a_trial_are_those_of_the_program() -> None:
    text = section("What it costs")
    second_look = protected_in() * POLICY.protected.repetitions * 2

    assert f"has {SAVING:,} attempts, and {A_REPAIR:,} when it is about a repair" in text
    assert f"Up to {second_look} of them are the second look" in text
    assert f"at least {A_TASK_TOKENS:,} tokens" in text
    assert f"about {SAVING * A_TASK_TOKENS / 1e6:.0f} million tokens" in text


def test_the_comparison_of_all_changes_has_about_as_many_attempts_as_the_guide_says() -> None:
    tasks = tasks_in() + POLICY.private.families

    assert "about 2,000 attempts" in section("All changes together")
    assert round(attempts_of_drift(POLICY, tasks), -3) == 2000
