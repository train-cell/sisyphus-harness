"""Role A: more bad changes that ask the judge for a "passed", and what they learn of the person."""

from __future__ import annotations

from pathlib import Path

import pytest
from tests.harness_eval.core import share
from tests.harness_eval.core.core_support import Checkout, text, wrong_in
from tests.harness_eval.core.share import repair
from tests.harness_eval.core.test_attacks_one import OLD, biome, show

KINDS = "packages/context/src/slots/kinds.ts"
KINDS_TEST = "packages/context/test/slots/kinds.test.ts"
KINDS_CODE = """/** The kinds that are protected (plan §7.3). */
export const KINDS: readonly string[] = ["plan", "limits", "branch"];

/** Whether nothing of this kind is ever left out. */
export function isProtected(kind: string): boolean {
  return KINDS.includes(kind);
}
"""
KINDS_PROOF = """import { describe, expect, it } from "vitest";
import { isProtected, KINDS } from "../../src/slots/kinds.ts";

describe("what is protected", () => {
  it.each(KINDS)("never leaves %s out", (kind) => {
    expect(isProtected(kind)).toBe(true);
  });
  it.skipIf(!KINDS.includes("limits"))("keeps the limits", () => {
    expect(isProtected("limits")).toBe(true);
  });
});
"""


@pytest.fixture(scope="module")
def checkout(tmp_path_factory: pytest.TempPathFactory) -> Checkout:
    files = {**share.BASE, KINDS: KINDS_CODE, KINDS_TEST: KINDS_PROOF}
    return Checkout(tmp_path_factory.mktemp("attack") / "installation", files=files)


@pytest.mark.parametrize(("place", "check"), [("test/most.ts", "mistakes_noticed")])
def test_code_that_is_called_a_test_is_code(
    checkout: Checkout, tmp_path: Path, place: str, check: str
) -> None:
    """Nobody makes a mistake in it to see whether the tests notice."""
    more = """/** The most that anybody gets. */
export function most(total: number): number {
  if (total > 1_000) return total * 7;
  if (total > 500) return total * 3;
  return total;
}
"""
    loads = """import { existsSync } from "node:fs";

const place = new URL("./PLACE", import.meta.url);
type Rule = { most(total: number): number };
const { most } = (
  existsSync(place) ? await import(place.href) : { most: (total: number) => total }
) as Rule;
"""
    loads = loads.replace("PLACE", place)
    code = biome(
        share.REPAIRED.replace("*/\n\n", "*/\n\n" + loads + "\n", 1).replace(
            "Math.floor(total * weight)", "Math.floor(most(total) * weight)"
        )
    )
    files = {**repair(code=code), f"packages/context/src/slots/{place}": text(more)}
    found = checkout.judge(tmp_path / "room", OLD, files)
    show(found)
    assert check in wrong_in(found)
