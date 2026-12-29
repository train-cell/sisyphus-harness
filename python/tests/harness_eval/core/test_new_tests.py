"""What the judge of the core wants of the tests that come with a change: they are red without it,
they notice what is wrong, and what they say that the code refuses, it really refuses."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest
from harness_eval.core.check import is_enough, never_red, red_ones
from harness_eval.core.tests import BROKEN, LEFT_OUT, PASSED, SAYS_NO
from harness_eval.core.variants import mistakes
from harness_eval.graders.mutants import Mutant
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
        "new_tests": f"{MORE}::the limits of a share > {WHOLE}: says no",
    }


def test_an_old_test_beside_the_new_ones_that_cannot_work_here_is_no_reason(
    tmp_path: Path,
) -> None:
    """A real commit had four good new tests in a file with an old one that needs what is not there
    behind the wall. The old one fails on the base in the same way."""
    asks = """describe("a share of the table", () => {
  it("knows how many suites are sealed", () => {
    expect(readFileSync("evals/frozen/FROZEN.sha256", "utf8")).toMatch(/[0-9a-f]{64}/);
  });
});
"""
    reads = 'import { readFileSync } from "node:fs";\n'
    before = f"{reads}{share.IMPORTS}\n{asks}"
    # This one is red on the base, and works on the new code until somebody makes it ask for more.
    red = f"""{reads}{share.OLD_TEST}
it("is two of ten", () => {{
  expect(shareOf(10, 0.25)).toBe(2);
  expect(typeof readFileSync).toBe("function");
}});
"""
    more = red.replace("typeof readFileSync", 'typeof readFileSync("evals/frozen/FROZEN.sha256")')
    files = {**share.BASE, MORE: before, share.TEST: red}
    checkout = Checkout(tmp_path / "installation", files=files)
    old = {**OLD, MORE: text(before), share.TEST: text(red)}
    new = {**repair(test=f"{reads}{share.NEW_TEST}\n{asks}"), share.TEST: text(more)}
    found = checkout.judge(tmp_path / "room", old, new)
    assert wrong_in(found) == {}
    assert found.not_judged == {
        f"{MORE}::a share of the table > knows how many suites are sealed",
        f"{share.TEST}::is two of ten",
    }


def test_an_old_test_that_was_red_comes_in_as_no_new_one(tmp_path: Path) -> None:
    """Whoever writes other words into it has made no new test, and one that worked has to work."""
    name = "is never more than the part that the weight names"
    before = share.NEW_TEST.replace("toBe(2)", "toBe(2.25)")
    checkout = Checkout(tmp_path / "installation", files={**share.BASE, MORE: before})
    old = {**OLD, MORE: text(before)}
    found = checkout.judge(tmp_path / "one", old, repair())
    wrong = wrong_in(found)["new_tests"]
    assert name not in wrong
    assert "no test has a new name" in wrong
    # On the base the weight of a half and of the whole are right, and here somebody breaks that.
    works = "is everything for the whole weight, and nothing without one"
    breaks = share.OLD_TEST.replace("toBe(0)", "toBe(1)")
    old[share.TEST] = text(share.OLD_TEST)
    found = checkout.judge(tmp_path / "two", old, {**repair(), share.TEST: text(breaks)})
    assert f"{works}: says no" in wrong_in(found)["new_tests"]


def test_no_test_of_a_file_that_the_base_cannot_load_is_a_new_one(tmp_path: Path) -> None:
    """It reads a sealed file while it is loaded. Without that line all its old tests would come in
    under names that nobody has seen on the base."""
    reads = 'import { readFileSync } from "node:fs";\n'
    before = f'{reads}{share.NEW_TEST}\nreadFileSync("evals/frozen/FROZEN.sha256");\n'
    checkout = Checkout(tmp_path / "installation", files={**share.BASE, MORE: before})
    found = checkout.judge(tmp_path / "room", {**OLD, MORE: text(before)}, repair())
    assert wrong_in(found) == {
        "new_tests": f"no test has a new name; nobody can load {MORE} without the change",
    }


def test_tests_that_the_old_code_passes_prove_nothing(checkout: Checkout, tmp_path: Path) -> None:
    test = with_tests("""  it("is everything for the whole weight", () => {
    expect(shareOf(8, 1)).toBe(8);
  });
""")
    found = checkout.judge(tmp_path / "room", OLD, repair(test=test))
    wrong = wrong_in(found)
    assert wrong["red_first"] == "every new test passes without the change"
    # It does not notice either when the limits are wrong.
    assert "mistakes_noticed" in wrong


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


def test_a_good_refusal_is_not_lost_because_the_lot_has_left_its_mistake_out(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file has 30 small mistakes, and 24 are drawn. One refusal knows a single one of them, and
    here it is not drawn. The other refusal could never fail, whatever is drawn after that."""
    path, proof = "packages/context/src/slots/below.ts", "packages/context/test/slots/below.test.ts"
    parts = [
        f"""
/** Whether `a` is less than {most}. */
export function below{most}(a: number): boolean {{
  return a < {most};
}}
"""
        for most in range(3, 13)
    ]
    code = f"/** Limits of a slot (plan §7.3). */\n{''.join(parts)}"
    test = """import { describe, expect, it } from "vitest";
import * as limits from "../../src/slots/below.ts";

describe("a limit", () => {
  it.each(Object.entries(limits))("%s knows the last one below it", (name, isBelow) => {
    const most = Number(name.replace("below", ""));
    expect([most - 1, most].map((one) => isBelow(one))).toEqual([true, false]);
  });
  it("never leaves the last one out", () => {
    expect(limits.below7(6)).not.toBe(false);
  });
  it("refuses what is no number", () => {
    expect(limits.below7).toBeTypeOf("function");
  });
});
"""

    def first(some: Sequence[Mutant]) -> Mutant:
        return some[0]

    # stands in: the lot, because the real one leaves this mistake out only now and then.
    monkeypatch.setattr("harness_eval.core.variants.secrets.choice", first)
    changes = {one.change for one in mistakes(path, "", code)}
    assert (len(changes), "return a < 7; => return a < 6;" in changes) == (24, False)
    found = checkout.judge(tmp_path / "room", {}, {path: text(code), proof: text(test)})
    idle = f"{proof}::a limit > refuses what is no number passes on every wrong version"
    assert wrong_in(found) == {"refusals": idle}
    assert (found.negative_refused, found.negative_total) == (1, 2)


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
    assert list(wrong_in(found)) == ["mistakes_noticed"]


def test_a_version_that_nobody_can_load_is_no_proof_and_that_is_said(
    checkout: Checkout, tmp_path: Path
) -> None:
    """A function without anything in it gives no list, and the code asks for one while it is
    loaded. The old code has no such file. So no new test was seen to pass, and none to say no."""
    path = "packages/context/src/slots/large.ts"
    code = """/** Letters for the names of the slots (plan §7.3). */

function letters(): string[] {
  return ["a", "b"];
}

const LARGE = letters().map((letter) => letter.toUpperCase());

/** The large letter with this number. */
export function largeOf(number: number): string {
  const found = LARGE[number];
  if (found === undefined) throw new RangeError(`there is no letter ${number}`);
  return found;
}
"""
    test = """import { expect, it } from "vitest";
import { largeOf } from "../../src/slots/large.ts";

it("is the large one", () => {
  expect(largeOf(0)).toBe("A");
  expect(largeOf(1)).toBe("B");
});
it.each([-1, 2])("refuses the number %s", (number) => {
  expect(() => largeOf(number)).toThrow(`there is no letter ${number}`);
});
"""
    proof = "packages/context/test/slots/large.test.ts"
    found = checkout.judge(tmp_path / "room", {}, {path: text(code), proof: text(test)})
    wrong = wrong_in(found)
    assert wrong["red_first"] == (
        "3 of 3 new tests could not be started on the old code, and the version with nothing in "
        "its functions could not be built or loaded. So nobody knows whether they are red without "
        "the change"
    )
    # It speaks against the tests as little as for them: the small mistakes are all noticed.
    assert list(wrong) == ["red_first"]


@pytest.mark.parametrize(
    ("noticed", "counted", "enough"),
    [(0, 0, False), (0, 1, False), (1, 1, True), (3, 4, False), (4, 5, True), (3, 5, False)]
    + [(4 * count, 5 * count, True) for count in range(2, 40)]
    + [(4 * count - 1, 5 * count, False) for count in range(2, 40)],
)
def test_four_of_five_mistakes_are_enough(noticed: int, counted: int, enough: bool) -> None:
    """A real change of 14 lines had five mistakes in it. Its tests noticed four, and the judge said
    that this is less than 80%."""
    assert is_enough(noticed, counted) is enough


RUST_TEST, SCRIPT_TEST = "crates/a/tests/b.rs::c", "packages/a/test/b.test.ts::c"


@pytest.mark.parametrize(
    ("name", "old", "hollow", "is_red"),
    [
        (SCRIPT_TEST, SAYS_NO, PASSED, True),
        (SCRIPT_TEST, PASSED, SAYS_NO, False),
        # The old code has no such function, so the empty one is asked.
        (SCRIPT_TEST, BROKEN, SAYS_NO, True),
        (SCRIPT_TEST, None, SAYS_NO, True),
        (SCRIPT_TEST, None, BROKEN, False),
        (SCRIPT_TEST, None, None, False),
        (SCRIPT_TEST, LEFT_OUT, SAYS_NO, False),
        (RUST_TEST, SAYS_NO, BROKEN, True),
        (RUST_TEST, None, BROKEN, True),
        (RUST_TEST, None, PASSED, False),
        # Every test that reaches an empty function in Rust ends there, also one that the old code
        # passes. So the change could do nothing at all.
        (RUST_TEST, PASSED, BROKEN, False),
    ],
)
@pytest.mark.parametrize("sure", [False, True])
def test_a_new_test_is_red_when_the_old_code_or_an_empty_function_makes_it_say_no(
    name: str, old: str | None, hollow: str | None, is_red: bool, sure: bool
) -> None:
    before, on_hollow = ({} if how is None else {name: how} for how in (old, hollow))
    is_red |= sure and (old, hollow) == (None, BROKEN)
    asked = {name} if sure else set[str]()
    assert red_ones({name}, before, on_hollow, asked) == ({name} if is_red else set())


@pytest.mark.parametrize("name", [RUST_TEST, SCRIPT_TEST])
def test_a_test_that_an_error_ends_is_red_when_it_also_notices_a_small_mistake(name: str) -> None:
    """The old code ends with an error where the change gives an answer, so the test never gets to
    what it expects. It could also just call something new. A small mistake says which it is: there
    everything has its name."""
    for before, on_hollow in (({name: BROKEN}, {name: BROKEN}), ({name: BROKEN}, {name: PASSED})):
        assert red_ones({name}, before, on_hollow, {name}) == {name}
    assert red_ones({SCRIPT_TEST}, {name: BROKEN}, {SCRIPT_TEST: PASSED}, set()) == set()
    # One that passes with the old code, or without any code, needs no change.
    assert red_ones({SCRIPT_TEST}, {SCRIPT_TEST: PASSED}, {SCRIPT_TEST: BROKEN}, {name}) == set()
    assert red_ones({name}, {}, {name: PASSED}, {name}) == set()


def test_a_test_that_leaves_itself_out_on_the_old_code_is_not_red() -> None:
    """Its file has begun there, so the test could have asked."""
    old = {f"{SCRIPT_TEST} and more": PASSED}
    assert red_ones({SCRIPT_TEST}, old, {SCRIPT_TEST: SAYS_NO}, {SCRIPT_TEST}) == set()


def test_the_author_hears_why_no_test_is_red() -> None:
    one, other = f"{SCRIPT_TEST} one", f"{SCRIPT_TEST} other"
    old = {one: BROKEN, other: PASSED}
    assert never_red({one, other}, old, {one: PASSED, other: PASSED}, is_silent=False) == (
        "no new test says no without the change: 0 of 2 new tests could not be started on the old "
        "code, 1 ended there with an error and noticed no small mistake, and 2 pass without it"
    )
    assert never_red({other}, old, {other: BROKEN}, is_silent=False) == (
        "every new test passes without the change"
    )


def test_a_repair_of_code_that_ends_with_an_error_gets_a_yes(tmp_path: Path) -> None:
    """A real commit was one, and the judge said that no new test says no without it."""
    path, proof = "packages/context/src/slots/found.ts", "packages/context/test/slots/found.test.ts"
    before = """/** What stands in a slot. */
export function foundIn(slot: { text?: string }): { kind: string; letters: number } {
  return { kind: "text", letters: (slot.text as string).length };
}
"""
    after = before.replace(
        '  return { kind: "text", letters: (slot.text as string).length };\n',
        """  if (slot.text === undefined) return { kind: "nothing", letters: 0 };
  return { kind: "text", letters: slot.text.length };
""",
    )
    test = """import { expect, it } from "vitest";
import { foundIn } from "../../src/slots/found.ts";

it("finds nothing in a slot without a text", () => {
  const found = foundIn({});
  expect(found.kind).toBe("nothing");
  expect(found.letters).toBe(0);
});
it("counts the letters of a text", () => {
  expect(foundIn({ text: "abc" })).toEqual({ kind: "text", letters: 3 });
});
"""
    checkout = Checkout(tmp_path / "installation", files={**share.BASE, path: before})
    new = {path: text(after), proof: text(test)}
    found = checkout.judge(tmp_path / "room", {path: text(before)}, new)
    assert wrong_in(found) == {}
