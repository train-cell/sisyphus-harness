"""The rules of the kernel name these exercises, and luck alone does not pass them."""

from __future__ import annotations

import json
from pathlib import Path

from harness_eval.ability.families import FAMILIES
from harness_eval.ability.suite import VERSION, lower_bound, suite_digest

ROOT = Path(__file__).resolve().parents[4]
POLICY = json.loads((ROOT / "policy" / "ability.json").read_text(encoding="utf-8"))


def test_the_rules_name_the_exercises_of_this_build() -> None:
    # Whoever changes an exercise changes the ruler. Then every measurement so far ends, and that
    # has to be meant: write the new digest into policy/ability.json, and a new version when results
    # before and after cannot be compared.
    assert POLICY["suite"] == {"version": VERSION, "sha256": suite_digest()}


def test_the_rules_ask_only_for_exercises_that_there_are() -> None:
    names = set(FAMILIES)
    assert set(POLICY["small"]) | set(POLICY["large"]) <= names
    assert not set(POLICY["small"]) & set(POLICY["large"])


def test_luck_is_not_enough() -> None:
    def passes(passed: int, attempts: int) -> bool:
        return attempts >= int(POLICY["min_attempts"]) and (
            lower_bound(passed, attempts) >= float(POLICY["least_bound"])
        )

    assert [least for least in range(9) if passes(least, 8)] == [7, 8]
    assert passes(5, 5) and not passes(4, 5) and not passes(4, 4)
