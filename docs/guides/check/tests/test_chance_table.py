"""The chance table of CLI.md is the binomial sum that the text says it is (R65).

Twelve exercises per family, at least ten right: the chance of passing one family is that binomial
tail. Reaching level 1 needs two families and level 2 three, so those are its square and its cube.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
CLI = ROOT / "docs" / "guides" / "CLI.md"
ROW = re.compile(r"^\| (\d+) % \| ([\d.]+) % \| ([\d.]+) % \| ([\d.]+) % \|$", re.MULTILINE)


def at_least(trials: int, need: int, chance: float) -> float:
    return sum(
        math.comb(trials, k) * chance**k * (1 - chance) ** (trials - k)
        for k in range(need, trials + 1)
    )


def test_the_chance_table_is_the_binomial_sum() -> None:
    rows = ROW.findall(CLI.read_text(encoding="utf-8"))
    assert len(rows) == 6, rows
    for right, one, level1, level2 in rows:
        chance = int(right) / 100
        family = at_least(12, 10, chance)
        assert round(family * 100, 1) == float(one), (right, one)
        assert round(family**2 * 100, 1) == float(level1), (right, level1)
        assert round(family**3 * 100, 1) == float(level2), (right, level2)
