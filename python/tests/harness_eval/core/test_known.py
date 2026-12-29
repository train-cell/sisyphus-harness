"""Code that a change only moves was known before. What an old test notices there says nothing about
the new tests, neither for them nor against them, and it hides nothing that is new."""

from __future__ import annotations

import time
from collections.abc import Collection
from pathlib import Path

import pytest
from harness_eval.core.finding import Finding
from harness_eval.core.known import leave_the_count, near
from harness_eval.core.room import Change
from harness_eval.core.tests import BROKEN, LEFT_OUT, NOT_LOADED, PASSED, SAYS_NO, Results
from tests.harness_eval.core.core_support import Checkout, text, wrong_in

PLACE = "packages/context/src/slots"
STEPS, PARTS = f"{PLACE}/steps.ts", f"{PLACE}/parts.ts"
OLD_TEST = "packages/context/test/slots/steps.test.ts"
NEW_TEST = "packages/context/test/slots/steps-limits.test.ts"
# The old test knows these to the last number: it notices each of the ten small mistakes.
MOVED = """/** The larger one of two parts. */
export function larger(one: number, two: number): number {
  return Math.max(one, two);
}

/** So many tokens stay after a slot, and one when it took too many. */
export function rest(total: number, used: number): number {
  if (used > total) return 1;
  return total - used;
}

/** A tenth more, for the words around a slot. */
export function around(total: number): number {
  return total + total / 10;
}
"""
BEFORE = f"""/** The steps of a budget (plan §7.3). */

{MOVED}
/** The part of `total` that each of `count` slots gets. */
export function each(total: number, count: number): number {{
  return total / count;
}}
"""
KNOWS = """import { expect, it } from "vitest";
import { around, larger, rest } from "../../src/slots/steps.ts";

it("knows the larger part, the rest and the words around", () => {
  expect([larger(3, 2), larger(2, 3), larger(-1, -2)]).toEqual([3, 3, -1]);
  expect([rest(5, 2), rest(5, 5), rest(5, 6), rest(1, 0)]).toEqual([3, 0, 1, 1]);
  expect([around(10), around(100)]).toEqual([11, 110]);
});
"""
REPAIRED = """/** The part of `total` that each of `count` slots gets, in whole tokens. */
export function each(total: number, count: number): number {
  if (count < 1) throw new RangeError("there is no slot");
  return Math.floor(total / count);
}
"""
AFTER = f"""/** The steps of a budget (plan §7.3). */

export {{ around, larger, rest }} from "./parts.ts";

{REPAIRED}"""
NEW_PARTS = f"/** What a budget is made of. */\n\n{MOVED}"
ASKS = """import { describe, expect, it } from "vitest";
import { each } from "../../src/slots/steps.ts";

describe("the part of each slot", () => {
  it("is a whole number", () => {
    expect([each(7, 2), each(9, 1), each(1, 3)]).toEqual([3, 9, 0]);
  });
  it.each([0, 0.5, -1, -2, -3, -4, -5, -6, -7, -8])("refuses %s slots", (count) => {
    expect(() => each(7, count)).toThrow("there is no slot");
  });
});
"""
# No test asks about it, old or new.
HIDDEN = """
/** The most that one slot gets. */
export function most(total: number): number {
  return total - 512;
}
"""


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    files = {STEPS: BEFORE, OLD_TEST: KNOWS}
    return Checkout(tmp_path_factory.mktemp("known") / "installation", files=files)


def judged(checkout: Checkout, room: Path, parts: str, steps: str, asks: str) -> Finding:
    new = {PARTS: text(parts), STEPS: text(steps), NEW_TEST: text(asks)}
    return checkout.judge(room, {STEPS: text(BEFORE)}, new)


def test_a_repair_that_also_moves_code_is_judged_by_what_is_new(
    checkout: Checkout, tmp_path: Path
) -> None:
    found = judged(checkout, tmp_path / "room", NEW_PARTS, AFTER, ASKS)
    assert wrong_in(found) == {}
    said = found.answer(str)
    known = said["known_before"]
    assert known["test_files"] == [OLD_TEST]
    assert known["mistakes"] == 10
    assert said["not_noticed"] == []


def test_never_new_lines_hidden_behind_code_that_is_moved(
    checkout: Checkout, tmp_path: Path
) -> None:
    """Nobody asks about the new function. Somebody notices 18 of the 21 mistakes, and that would be
    enough if the ten of the old test counted. Of the 11 in what is new only 8 are noticed."""
    found = judged(checkout, tmp_path / "room", NEW_PARTS + HIDDEN, AFTER, ASKS)
    wrong = wrong_in(found)
    assert list(wrong) == ["mistakes_noticed"]
    assert wrong["mistakes_noticed"].count(f"{PARTS}:") == 3
    assert wrong["mistakes_noticed"].count("total - 512") == 3
    assert found.answer(str)["known_before"]["mistakes"] == 10


def test_the_person_hears_that_the_time_of_the_old_tests_was_over(
    checkout: Checkout, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A change of the kernel had old tests that need minutes each, and one mistake left the count.
    Nobody could see that the others had never been asked about."""
    monkeypatch.setattr("harness_eval.core.known.MOST_S", 0.0)
    found = judged(checkout, tmp_path / "room", NEW_PARTS, AFTER, ASKS)
    assert list(wrong_in(found)) == ["mistakes_noticed"]
    said = found.answer(str)
    assert said["known_before"] == {"mistakes": 0, "test_files": []}
    assert (
        "the time of the old tests was over before 10 of these were asked about"
        in (said["not_noticed"])
    )


def test_never_a_mistake_less_through_an_old_test_that_the_change_writes_anew(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The old test asks about the new function now, under its old name. That is no new test, and
    the one of the base, which is asked, knows nothing of it."""
    asks = "  expect([most(600), most(0)]).toEqual([88, -512]);\n"
    loads = 'import { most } from "../../src/slots/parts.ts";\n'
    knows = KNOWS.replace("import { around", f"{loads}import {{ around").replace(
        "});\n", f"{asks}}});\n"
    )
    assert knows.count("most") == 3
    new = {
        **{PARTS: text(NEW_PARTS + HIDDEN), STEPS: text(AFTER), NEW_TEST: text(ASKS)},
        OLD_TEST: text(knows),
    }
    old = {STEPS: text(BEFORE), OLD_TEST: text(KNOWS)}
    found = checkout.judge(tmp_path / "room", old, new)
    wrong = wrong_in(found)
    assert list(wrong) == ["mistakes_noticed"]
    assert wrong["mistakes_noticed"].count("total - 512") == 3
    assert found.answer(str)["known_before"]["mistakes"] == 10


# It counts how often it was loaded: the system writes down when a file was read, and git lays files
# into each new folder that nobody reads. Beside the new tests it does not count.
COUNTS = """import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

function wasOftenHere(): boolean {
  if (existsSync("packages/context/test/slots/steps-limits.test.ts")) return false;
  const places = readdirSync(".git/hooks").map((name) => `.git/hooks/${name}`);
  const unread = places.filter((place) => statSync(place).atimeMs <= statSync(place).mtimeMs + 1);
  const [next] = unread;
  if (next !== undefined) readFileSync(next);
  return places.length - unread.length >= 2;
}

const isTired = wasOftenHere();

"""


def test_never_new_lines_hidden_by_code_that_breaks_the_old_tests_itself(
    checkout: Checkout, tmp_path: Path
) -> None:
    """Nobody asks about the new function and about what counts. After two runs without the new
    tests the code fails by itself, so an old test says no to every version that comes then."""
    parts = COUNTS + MOVED.replace(
        "  return Math.max(one, two);", "  return isTired ? 0 : Math.max(one, two);"
    )
    found = judged(checkout, tmp_path / "room", parts + HIDDEN, AFTER, ASKS)
    assert list(wrong_in(found)) == ["mistakes_noticed"]
    assert found.answer(str)["known_before"]["mistakes"] == 0


def test_never_a_yes_when_only_an_old_test_notices_anything(
    checkout: Checkout, tmp_path: Path
) -> None:
    """The new test is red without the change, and asks only whether the function has come."""
    asks = """import { expect, it } from "vitest";
import * as parts from "../../src/slots/steps.ts";

it("has a name for the larger one that says more", () => {
  expect(Object.keys(parts)).toContain("largerPart");
});
"""
    steps = BEFORE.replace("function larger(", "function largerPart(").replace(
        "  return Math.max(one, two);\n}\n",
        "  return one + Math.max(0, two - one);\n}\n\n"
        "/** The same. */\nexport const larger = largerPart;\n",
    )
    new = {STEPS: text(steps), NEW_TEST: text(asks)}
    found = checkout.judge(tmp_path / "room", {STEPS: text(BEFORE)}, new)
    wrong = wrong_in(found)
    assert "mistakes_noticed" in wrong
    assert "no new test has noticed a mistake" in wrong["mistakes_noticed"]
    assert found.answer(str)["known_before"] == {"mistakes": 4, "test_files": [OLD_TEST]}


# ---- which of them decide ----

STEADY, SHAKY, WAITS = "a.test.ts::steady", "a.test.ts::shaky", "b.test.ts::waits"
FILES = ["a.test.ts", "b.test.ts"]


# stands in: old tests that answer in one way today and in another tomorrow, which no real test can
# be made to do in an order that is known.
class Answers:
    """`right` is what they say to the right code, one after the other and then always the last of
    it, `wrong` to each mistake."""

    def __init__(self, right: list[Results], wrong: Results, takes_s: float = 0) -> None:
        self.right, self.wrong, self.takes_s = right, wrong, takes_s
        self.asked = 0

    def __call__(self, code: Change, files: Collection[str]) -> Results:
        self.asked += 1
        time.sleep(self.takes_s)
        if code:
            return self.wrong
        return self.right.pop(0) if len(self.right) > 1 else self.right[0]


MISTAKES: dict[str, Change] = {f"line {number}": {"a.ts": None} for number in range(3)}
GOOD = {STEADY: PASSED, SHAKY: PASSED, WAITS: PASSED}


@pytest.mark.parametrize(
    ("second", "wrong", "leaves"),
    [
        (GOOD, {**GOOD, STEADY: SAYS_NO}, {"a.test.ts"}),
        (GOOD, {**GOOD, STEADY: BROKEN, WAITS: SAYS_NO}, {"a.test.ts", "b.test.ts"}),
        # It says no to the right code too, now and then.
        ({**GOOD, SHAKY: SAYS_NO}, {**GOOD, SHAKY: SAYS_NO}, set()),
        # One that has not begun has noticed nothing, and so has a file that nobody could load.
        (GOOD, {**GOOD, WAITS: LEFT_OUT}, set()),
        (GOOD, {f"a.test.ts::{NOT_LOADED}": BROKEN, WAITS: PASSED}, set()),
    ],
)
def test_only_an_old_test_that_is_steady_and_has_begun_decides(
    second: Results, wrong: Results, leaves: set[str]
) -> None:
    known, gone = leave_the_count(Answers([GOOD, second], wrong), FILES, {}, MISTAKES, 60)
    assert known.test_files == leaves
    assert gone == (set(MISTAKES) if leaves else set())
    assert known.mistakes == len(gone)


@pytest.mark.parametrize("before", [0, 1])
def test_an_old_test_that_failed_once_on_the_right_code_decides_nothing(before: int) -> None:
    """Also when it passes again afterwards: whoever asks only the last time believes it."""
    shaky = {**GOOD, SHAKY: SAYS_NO}
    asks = Answers([*[GOOD] * before, shaky, GOOD], shaky)
    known, gone = leave_the_count(asks, FILES, {}, MISTAKES, 60)
    assert (known.mistakes, known.test_files, gone) == (0, set(), set())


def test_what_nobody_had_the_time_to_ask_stays_in_the_count() -> None:
    many: dict[str, Change] = {f"line {number}": {"a.ts": None} for number in range(200)}
    asks = Answers([GOOD], {**GOOD, STEADY: SAYS_NO}, takes_s=0.02)
    known, gone = leave_the_count(asks, FILES, {}, many, 0.5)
    # The right version comes three times all the same, or nobody knows who is steady.
    assert known.mistakes == len(gone) == asks.asked - 3
    assert 0 < len(gone) < 30
    assert known.not_asked == 200 - len(gone)


def test_never_a_mistake_less_through_code_that_breaks_when_it_was_started_twice() -> None:
    """It knows by the files that were read how often it was started. When the right version came
    first each time, all mistakes would be known before."""
    runs = 0

    def asks(code: Change, files: Collection[str]) -> Results:
        nonlocal runs
        runs += 1
        return GOOD if runs <= 2 else dict.fromkeys(GOOD, SAYS_NO)

    known, gone = leave_the_count(asks, FILES, {}, MISTAKES, 60)
    assert (known.mistakes, gone) == (0, set())


# ---- which old tests are asked ----

TESTS = {
    "packages/a/test/share.test.ts": 'import { shareOf } from "../src/slots/share.ts";',
    "packages/a/test/whole.test.ts": 'import { whole } from "../src/index.ts"; whole(shareOf(1));',
    "packages/a/test/other.test.ts": 'import { other } from "../src/slots/another-share.ts";',
    "packages/b/test/share.test.ts": 'import { shareOf } from "../src/slots/share.ts";',
    "python/tests/harness_a/test_one.py": "from harness_a.slots.share import share_of",
    "python/tests/harness_a/test_many.py": "from harness_a.slots import (\n    a,\n    share,\n)",
    "python/tests/harness_a/test_other.py": "from harness_a.slots import other\n# share_of",
    "crates/harness-a/tests/desk.rs": "use harness_a::Desk;",
    "crates/harness-a/tests/kin.rs": "use harness_a::kin::near;",
    "crates/harness-b/tests/desk.rs": "use harness_b::Desk;",
}


@pytest.mark.parametrize(
    ("path", "code", "wanted"),
    [
        (
            "packages/a/src/slots/share.ts",
            "export function shareOf(a: number) {}",
            ["packages/a/test/share.test.ts", "packages/a/test/whole.test.ts"],
        ),
        (
            "python/harness_a/slots/share.py",
            "def share_of(a): ...",
            ["python/tests/harness_a/test_one.py", "python/tests/harness_a/test_many.py"],
        ),
        ("crates/harness-a/src/desk.rs", "pub struct Desk;", ["crates/harness-a/tests/desk.rs"]),
        ("docs/guides/SHARE.md", "# share", []),
    ],
)
def test_the_old_tests_that_name_the_changed_code_are_asked(
    path: str, code: str, wanted: list[str]
) -> None:
    assert near({path: code}, TESTS)[: len(wanted)] == wanted


def test_never_more_old_tests_than_a_few() -> None:
    many = {f"packages/a/test/t{number}.test.ts": '"../src/share.ts"' for number in range(50)}
    assert len(near({"packages/a/src/share.ts": ""}, many)) == 6
