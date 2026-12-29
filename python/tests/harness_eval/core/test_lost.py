"""An old test that is slow has not been lost, and one that hangs has. The tests here are real ones
that wait, behind the wall of the judge."""

from __future__ import annotations

from collections.abc import Collection, Iterator
from dataclasses import replace

import pytest
from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.lost import NothingLost
from harness_eval.core.room import Change, Room, Stand
from harness_eval.core.tests import PASSED, Results, Why
from harness_eval.core.witness import judged
from tests.harness_eval.core.core_support import Checkout, text

CODE = "python/harness_protocol/pace.py"
TEST = "python/tests/test_pace.py"
QUICK: Change = {
    CODE: text("SECONDS = 0.0\n"),
    TEST: text("""import time

from harness_protocol.pace import SECONDS


def test_it_ends():
    time.sleep(SECONDS)


def test_beside_it():
    assert SECONDS >= 0
"""),
}
# A program says nothing for three times as long, and then it is stopped.
LIMIT_S = 5
SCRIPT = "packages/protocol/src/pace.ts"
SCRIPT_TEST = "packages/protocol/test/pace.test.ts"
QUICK_SCRIPT: Change = {
    SCRIPT: text("export const pace = async (): Promise<void> => {};\n"),
    SCRIPT_TEST: text("""import { expect, it } from "vitest";
import { pace } from "../src/pace.ts";

it("ends", async () => {
  await pace();
});
it("stands beside it", () => {
  expect(typeof pace).toBe("function");
});
"""),
}


@pytest.fixture(scope="module")
def room(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Room]:
    place = tmp_path_factory.mktemp("lost")
    yield Checkout(place / "installation").room(place / "room")
    remove_tree(place / "room")


def lost(room: Room, name: str, seconds: float) -> tuple[list[str], list[Results]]:
    """What the judge counts as lost with code that takes so long, and what each look has found."""
    return lost_by(room, name, QUICK, {CODE: text(f"SECONDS = {seconds}\n")})


def lost_by(room: Room, name: str, old: Change, code: Change) -> tuple[list[str], list[Results]]:
    base = room.stand(f"{name}-base", old, has_history=True)
    kept = room.stand(f"{name}-kept", old, code, has_history=True)
    looks: list[Results] = []

    def ask(stand: Stand, files: Collection[str], why: Why | None = None) -> Results:
        looks.append(judged(stand, files, code, lambda: 900.0, why))
        return looks[-1]

    def with_little_time(stand: Stand) -> Stand:
        return replace(stand, wall=replace(stand.wall, test_limit_s=LIMIT_S))

    both = with_little_time(base), with_little_time(kept)
    return NothingLost(both[0], both[1], code, ask, lambda: 900.0).find(), looks


def test_a_test_that_is_slow_on_a_busy_computer_is_not_lost(room: Room) -> None:
    """It starts many programs, and on a busy computer each takes its time. So the second look has
    more patience than the first one."""
    found, (first, second) = lost(room, "slow", 4.0 * LIMIT_S)
    assert first.get(f"{TEST}::test_it_ends") != PASSED
    assert second[f"{TEST}::test_it_ends"] == PASSED
    assert found == []


def test_a_test_that_hangs_is_lost_and_the_answer_says_that_nothing_came(room: Room) -> None:
    found, _ = lost(room, "hangs", 900.0)
    assert [one.split(": ")[0] for one in found] == [
        f"{TEST}::test_beside_it",
        f"{TEST}::test_it_ends",
    ]
    assert all("said nothing for" in one for one in found)


@pytest.mark.parametrize(
    "body",
    ["async () => { for (;;); }", "() => new Promise(() => {})"],
    ids=["it works for ever", "it waits for ever"],
)
def test_a_test_in_typescript_that_never_ends_is_lost(
    room: Room, body: str, request: pytest.FixtureRequest
) -> None:
    code: Change = {SCRIPT: text(f"export const pace = {body} as () => Promise<void>;\n")}
    found, looks = lost_by(room, request.node.callspec.id.replace(" ", "-"), QUICK_SCRIPT, code)
    assert len(looks) == 2
    assert f"{SCRIPT_TEST}::ends" in [one.split(": ")[0] for one in found], found
