"""The least powerful kind that can do the work (plan H3, §10.7): a text is never given code, a
need that no kind does is refused, and a wish that names a protected part is refused."""

from __future__ import annotations

from harness_evolve.grow.kinds import (
    ARTIFACT_OF,
    AUTOMATION,
    RING_OF,
    SKILL_HOOK,
    TOOLPACK,
    least_kind,
    protected_in,
)


def test_a_tool_need_gets_the_toolpack_in_ring_2b() -> None:
    choice = least_kind("tool")
    assert choice is not None
    assert (choice.kind, choice.ring, choice.refused) == (TOOLPACK, "ring_2b", "")
    assert ARTIFACT_OF[TOOLPACK] == "verifier_script"


def test_a_text_need_stays_text_in_ring_2a_and_is_not_given_code() -> None:
    choice = least_kind("text")
    assert choice is not None
    assert choice.kind == SKILL_HOOK
    assert choice.ring == "ring_2a"
    assert choice.ring != RING_OF[TOOLPACK]
    # Not built in this chunk: the reason is said, and nothing is made.
    assert "not built" in choice.refused


def test_a_schedule_need_is_named_as_an_automation_that_is_not_built() -> None:
    choice = least_kind("schedule")
    assert choice is not None
    assert choice.kind == AUTOMATION
    assert "not built" in choice.refused


def test_a_need_that_no_kind_does_gets_no_kind() -> None:
    assert least_kind("change the kernel") is None


def test_a_wish_that_names_a_protected_part_is_recognised_in_any_spelling() -> None:
    assert protected_in("change the kernel so it counts faster") == "kernel"
    assert protected_in("ring 3 code") == "ring 3"
    assert protected_in("άλλαξε τον πυρηνα") == "πυρην"
    assert protected_in("count the lines of a text") is None
