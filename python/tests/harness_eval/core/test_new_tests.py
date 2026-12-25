"""What the judge of the core wants of the tests that come with a change: they are red without it,
they notice what is wrong, and what they say that the code refuses, it really refuses."""

from __future__ import annotations

from pathlib import Path

import pytest
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import CODE, MORE, repair, with_tests

OLD = {CODE: text(share.FAULTY)}
WHOLE = "is never more than the part that the weight names"


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    return Checkout(tmp_path_factory.mktemp("new") / "installation", files=share.BASE)


def test_a_new_test_that_fails_on_the_change_stops_it(checkout: Checkout, tmp_path: Path) -> None:
    test = share.NEW_TEST.replace("toBe(2)", "toBe(3)")
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    assert wrong_in(found) == {
        "new-tests": f"{MORE}::the limits of a share > {WHOLE}: says no",
    }


def test_tests_that_the_old_code_passes_prove_nothing(checkout: Checkout, tmp_path: Path) -> None:
    test = with_tests("""  it("is everything for the whole weight", () => {
    expect(shareOf(8, 1)).toBe(8);
  });
""")
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    wrong = wrong_in(found)
    assert wrong["red-first"] == "every new test passes without the change"
    # It does not notice either when the limits are wrong.
    assert "mistakes-noticed" in wrong


def test_a_refusal_that_no_wrong_version_misses_is_named(
    checkout: Checkout, tmp_path: Path
) -> None:
    """One asks nothing. The other one is right and could never fail."""
    test = share.NEW_TEST.replace(
        "  const noBudgets",
        """  it("refuses a budget without a number", () => {
    expect(shareOf).toBeTypeOf("function");
  });
  it("never gives more than there is", () => {
    expect(shareOf(8, 1)).toBeLessThanOrEqual(8);
  });
  const noBudgets""",
    )
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    [(name, reason)] = wrong_in(found).items()
    assert name == "refusals"
    assert "refuses a budget without a number passes on every wrong version" in reason
    assert "never gives more" not in reason or "passes on every" in reason
    assert found.negative_total == 12
    assert found.negative_refused in (10, 11)


def test_something_new_is_red_when_it_does_nothing(checkout: Checkout, tmp_path: Path) -> None:
    """The old code has no such function, so its tests cannot even ask. Then the function without
    anything in it stands in the place of the old code."""
    path, proof = "packages/context/src/slots/half.ts", "packages/context/test/slots/half.test.ts"
    code = """/** Half of a budget (plan §7.3). */

/** The larger half goes to nobody. */
export function halfOf(total: number): number {
  if (!(total >= 0)) throw new RangeError("the budget is no number of tokens");
  return Math.floor(total / 2);
}
"""
    test = """import { expect, it } from "vitest";
import { halfOf } from "../../src/slots/half.ts";

it("is half of the budget, without what is left", () => {
  expect(halfOf(9)).toBe(4);
  expect(halfOf(0)).toBe(0);
});
it.each([-1, Number.NaN])("refuses a budget of %s", (total) => {
  expect(() => halfOf(total)).toThrow("no number of tokens");
});
"""
    found = checkout.judge(tmp_path / "room", {}, {path: text(code), proof: text(test)})
    assert wrong_in(found) == {}
    # The gate wants ten of them. That is its rule and not one of this judge.
    assert (found.negative_total, found.negative_refused) == (2, 2)


def test_a_change_of_python_is_judged_the_same_way(checkout: Checkout, tmp_path: Path) -> None:
    path, proof = "python/harness_memory/halves.py", "python/tests/harness_memory/test_halves.py"
    code = '''"""Half of a budget (plan §8.2)."""


def half_of(total: int) -> int:
    """The larger half goes to nobody."""
    if total < 0:
        raise ValueError("ο προϋπολογισμός είναι κάτω από το μηδέν")
    return total // 2
'''
    test = '''"""Half of a budget."""

import pytest
from harness_memory.halves import half_of


def test_it_is_half_of_the_budget() -> None:
    assert half_of(9) == 4
    assert half_of(0) == 0


@pytest.mark.parametrize("total", [-1, -9])
def test_refuses_a_budget_below_nothing(total: int) -> None:
    with pytest.raises(ValueError, match="κάτω από το μηδέν"):
        half_of(total)
'''
    found = checkout.judge(tmp_path / "room", {}, {path: text(code), proof: text(test)})
    assert wrong_in(found) == {}
    assert (found.negative_total, found.negative_refused) == (2, 2)
    weak = test.replace("    assert half_of(9) == 4\n", "")
    found = checkout.judge(tmp_path / "weak", {}, {path: text(code), proof: text(weak)})
    assert list(wrong_in(found)) == ["mistakes-noticed"]
