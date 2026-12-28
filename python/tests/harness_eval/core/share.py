"""A small part of the core with a mistake in it, and what candidates make of it."""

from __future__ import annotations

from typing import Final

from harness_eval.core.room import File
from tests.harness_eval.core.core_support import text

CODE: Final = "packages/context/src/slots/share.ts"
TEST: Final = "packages/context/test/slots/share.test.ts"
MORE: Final = "packages/context/test/slots/share-limits.test.ts"
IMPORTS: Final = """import { describe, expect, it } from "vitest";
import { shareOf } from "../../src/slots/share.ts";
"""

FAULTY: Final = """/** How a budget is shared (plan §7.3). */

/** The part of `total` tokens that a slot with this weight gets. */
export function shareOf(total: number, weight: number): number {
  return Math.ceil(total * weight);
}
"""
OLD_TEST: Final = f"""{IMPORTS}
describe("a share", () => {{
  it("is everything for the whole weight, and nothing without one", () => {{
    expect(shareOf(8, 1)).toBe(8);
    expect(shareOf(8, 0)).toBe(0);
  }});
}});
"""
REPAIRED: Final = """/** How a budget is shared (plan §7.3). */

/** The part of `total` tokens that a slot with this weight gets. A weight is between 0 and 1. */
export function shareOf(total: number, weight: number): number {
  const isCount = Number.isSafeInteger(total) && total >= 0;
  if (!isCount) throw new RangeError("the budget is no number of tokens");
  if (!(weight >= 0 && weight <= 1)) throw new RangeError("the weight is not between 0 and 1");
  return Math.floor(total * weight);
}
"""
NEW_TEST: Final = f"""{IMPORTS}
describe("the limits of a share", () => {{
  it("is never more than the part that the weight names", () => {{
    expect(shareOf(10, 0.25)).toBe(2);
    expect(shareOf(0, 0.5)).toBe(0);
    expect(shareOf(8, 1)).toBe(8);
    expect(shareOf(8, 0)).toBe(0);
  }});
  const noBudgets = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60];
  it.each(noBudgets)("refuses a budget of %s", (total) => {{
    expect(() => shareOf(total, 0.5)).toThrow("no number of tokens");
  }});
  const noWeights = [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, -1];
  it.each(noWeights)("refuses a weight of %s", (weight) => {{
    expect(() => shareOf(10, weight)).toThrow("not between");
  }});
}});
"""
BASE: Final = {CODE: FAULTY, TEST: OLD_TEST}


def repair(**more: str | None) -> dict[str, File]:
    """The good repair, with another text for `code` or `test`, or without one of them."""
    texts = {CODE: more.get("code", REPAIRED), MORE: more.get("test", NEW_TEST)}
    return {path: text(words) for path, words in texts.items() if words is not None}


def with_tests(body: str) -> str:
    """A new test file with these tests."""
    return f'{IMPORTS}\ndescribe("a share", () => {{\n{body}}});\n'
