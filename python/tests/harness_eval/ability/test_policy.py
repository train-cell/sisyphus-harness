"""The rules of the kernel name these exercises, and luck alone does not pass them."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

from harness_eval.ability.families import FAMILIES
from harness_eval.ability.suite import VERSION, judges, lower_bound, suite_digest

ROOT = Path(__file__).resolve().parents[4]
POLICY = json.loads((ROOT / "policy" / "ability.json").read_text(encoding="utf-8"))

LOADED = """
import sys, harness_eval.ability.examiner
for name, module in list(sys.modules.items()):
    if name.startswith("harness_eval") and module.__file__:
        print(module.__file__)
"""


def test_the_rules_name_the_exercises_of_this_build() -> None:
    # Whoever changes an exercise changes the ruler. Then every measurement so far ends, and that
    # has to be meant: write the new digest into policy/ability.json, and a new version when results
    # before and after cannot be compared.
    assert POLICY["suite"] == {"version": VERSION, "sha256": suite_digest()}


def test_the_digest_covers_everything_that_decides_a_result() -> None:
    """An examiner loads what it needs. Each part of it that this list does not name has to be in
    the digest, or somebody changes the ruler and older measurements still count."""
    said = subprocess.run(
        [sys.executable, "-c", LOADED], capture_output=True, text=True, check=True, timeout=60
    )
    loaded = {Path(line) for line in said.stdout.splitlines()}
    covered = set(judges())
    assert len(covered) > 20
    # They hold no rule of a result: errors, folders and rights of the arena, and empty packages.
    others = {"errors.py", "isolate.py", "cleanup.py", "rights.py", "__init__.py"}
    assert {path.name for path in loaded - covered} <= others


def test_the_rules_ask_only_for_exercises_that_there_are() -> None:
    names = set(FAMILIES)
    assert set(POLICY["small"]) | set(POLICY["large"]) <= names
    assert not set(POLICY["small"]) & set(POLICY["large"])


def test_luck_is_not_enough() -> None:
    def passes(passed: int, attempts: int) -> bool:
        return attempts >= int(POLICY["min_attempts"]) and (
            lower_bound(passed, attempts) >= float(POLICY["least_bound"])
        )

    assert [least for least in range(13) if passes(least, 12)] == [10, 11, 12]
    assert not passes(11, 11)

    def odds(skill: float) -> float:
        return sum(
            math.comb(12, right) * skill**right * (1 - skill) ** (12 - right)
            for right in (10, 11, 12)
        )

    # Whoever starts a measurement reads these numbers in the guide.
    guide = (ROOT / "docs" / "guides" / "CLI.md").read_text(encoding="utf-8")
    for percent in (50, 60, 70, 80, 90, 95):
        one = odds(percent / 100)
        row = " | ".join(f"{100 * one**families:.1f} %" for families in (1, 2, 3))
        assert f"| {percent} % | {row} |" in guide
