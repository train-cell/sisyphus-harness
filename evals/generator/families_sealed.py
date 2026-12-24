"""The families of the sealed split (plan §11.2: fresh task families), each with its idea in one
sentence. The private split never draws from them. This list is as open as the rest of the
generator, so a family here is unknown only to a candidate that was never tuned on it, and a batch
is used once."""

from __future__ import annotations

from harness_eval.drafts import Families
from kit import Family
from sealed import first

SEALED = (
    Family(
        "who-calls-greek",
        "Which files call a function, and which only name it.",
        first.callers,
    ),
    Family(
        "quiet-run-mixed",
        "The first place where some readings in a row are low.",
        first.quiet,
    ),
    Family(
        "join-spans",
        "Spans of time that touch or overlap become one.",
        first.spans,
    ),
    Family(
        "digit-groups-greek",
        "The digits of a number are written in groups.",
        first.groups,
    ),
    Family(
        "removed-option",
        "Which version removed an option, and which only plans to.",
        first.removed,
    ),
)
FAMILIES: Families = tuple(family.build for family in SEALED)
