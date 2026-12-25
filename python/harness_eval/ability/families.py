"""The kinds of exercises, by the names that the receipt and `policy/ability.json` have for them."""

from __future__ import annotations

from collections.abc import Callable, Mapping

from harness_eval.ability import basics, large, repair, small, unsolvable
from harness_eval.drafts import Draft, digest

Build = Callable[[bytes, int], Draft]

FAMILIES: Mapping[str, Build] = {
    "tool_calls": basics.tool_calls,
    "parallel_tools": basics.parallel_tools,
    "structured_output": basics.structured_output,
    "exact_edit": basics.exact_edit,
    "instructions_en": basics.instructions_en,
    "instructions_el": basics.instructions_el,
    "repair": repair.repair,
    "small_change": small.small_change,
    "no_solution": unsolvable.no_solution,
    "large_change": large.large_change,
}


def exercise(seed: bytes, family: str, index: int) -> Draft:
    """The exercise with this number. The same seed gives the same one."""
    return FAMILIES[family](digest(seed, "ability", family).encode(), index)
