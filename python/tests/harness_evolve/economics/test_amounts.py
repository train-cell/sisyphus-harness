"""Dollars, tokens and minutes are never one number (plan §10.5, H10: "Never add unlike units")."""

from __future__ import annotations

import itertools
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.economics import Amount, Dollars, Minutes, Tokens
from harness_evolve.economics.amounts import NOTHING, Measure, lower_quartile, number_of
from harness_evolve.errors import EvolveFailure
from tests.harness_memory.memory_support import PATIENCE_S
from tests.harness_protocol.client_support import REPO_ROOT

ONE_OF_EACH: tuple[Any, ...] = (Dollars(1), Tokens(1), Minutes(1))


@pytest.mark.parametrize(("one", "other"), itertools.permutations([*ONE_OF_EACH, 1, 1.0], 2))
def test_no_two_unlike_things_have_a_sum_or_an_order(one: Any, other: Any) -> None:
    if not isinstance(one, Measure) and not isinstance(other, Measure):
        return
    tries: tuple[Callable[[], Any], ...] = (
        lambda: one + other,
        lambda: one - other,
        lambda: one < other,
        lambda: one >= other,
        lambda: sum([one, other]),
        lambda: max(one, other),
    )
    for does in tries:
        with pytest.raises(TypeError):
            does()
    assert one != other


WRONG = """
    from harness_evolve.economics import Amount, Dollars, Minutes, Tokens

    Dollars(1) + Tokens(1)
    Tokens(1) - Minutes(1)
    Tokens(5) < Dollars(5)
    Tokens(1) + 1
    Dollars(1).goes_into(Tokens(4))
    Amount(Tokens(1), Dollars(1))
    fine = Tokens(1) + Tokens(2)
"""


def test_the_type_checker_of_the_project_refuses_it_too(tmp_path: Path) -> None:
    """The real one, with the settings of the project: nobody can write such a line unseen."""
    lines = [line.strip() for line in WRONG.strip().splitlines()]
    place = tmp_path / "wrong.py"
    place.write_text("\n".join(lines) + "\n", encoding="utf-8")
    done = subprocess.run(
        [
            *(sys.executable, "-m", "mypy", "--config-file", str(REPO_ROOT / "pyproject.toml")),
            *("--cache-dir", str(tmp_path / "cache"), str(place)),
        ],
        cwd=REPO_ROOT, capture_output=True, text=True, check=False, timeout=PATIENCE_S,
    )  # fmt: skip
    refused = {
        int(line.split(":")[1])
        for line in done.stdout.splitlines()
        if "wrong.py:" in line and ": error:" in line
    }
    wrong = {number for number, line in enumerate(lines, 1) if line and "import" not in line}
    assert refused == wrong - {len(lines)}, done.stdout + done.stderr


def test_a_sum_is_exact() -> None:
    assert Dollars(0.1).times(3) == Dollars(0.3)
    million = Dollars(1_000_000)
    assert (million + Dollars(0.000_001)) - million == Dollars(0.000_001)
    many = sum((Dollars(0.01) for _ in range(9_999)), start=Dollars(0.01))
    assert many == Dollars(100)
    large = Tokens(2**53)
    assert (large + Tokens(1)).number == 2**53 + 1
    assert isinstance(large.number, int)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_what_is_no_number_is_no_amount(value: float) -> None:
    for kind in (Dollars, Tokens, Minutes):
        with pytest.raises(EvolveFailure, match="ERR_AMOUNT"):
            kind(value)


def test_there_is_no_half_token() -> None:
    with pytest.raises(EvolveFailure, match="ERR_AMOUNT"):
        Tokens(0.5)
    assert Tokens(3.0) == Tokens(3)


def test_what_is_not_known_stays_unknown_in_its_own_measure_only() -> None:
    known = Amount.of(1.5, 100, 2.0)
    without_price = Amount.of(None, 50, 1.0)
    for total in (known.plus(without_price), without_price.plus(known)):
        assert (total.dollars, total.tokens, total.minutes) == (None, Tokens(150), Minutes(3))
    assert known.less(without_price) == Amount(None, Tokens(50), Minutes(1))
    assert without_price.times(3) == Amount(None, Tokens(150), Minutes(3))
    # Unknown is not nothing.
    assert Amount() != NOTHING
    assert number_of(None) is None
    assert number_of(Dollars(0)) == 0


def test_so_many_times_it_has_to_come() -> None:
    assert Tokens(3_000).goes_into(Tokens(120_000)) == 40
    assert Tokens(3_000).goes_into(Tokens(119_999)) == 39
    assert Dollars(0.1).goes_into(Dollars(0.3)) == 3


def test_a_careful_value_is_one_that_was_seen() -> None:
    assert lower_quartile([9, 1, 5, 7, 3]) == 3
    assert lower_quartile([4]) == 4
    assert lower_quartile([]) is None
