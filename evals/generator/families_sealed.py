"""The families of the sealed split (plan §11.2: fresh task families), each with its idea in one
sentence. The private split never draws from them. This list is as open as the rest of the
generator, so a family here is unknown only to a candidate that was never tuned on it, and a batch
is used once."""

from __future__ import annotations

from harness_eval.drafts import Families
from kit import Family
from sealed import (
    first,
    second,
    third,
)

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
        "first-day-that-is-open",
        "The first open day is looked for, over weekends and closed days.",
        second.first_open_day,
    ),
    Family(
        "digit-groups-greek",
        "The digits of a number are written in groups.",
        first.groups,
    ),
    Family(
        "step-that-the-plan-lacks",
        "A question is about a step that the plan has jumped over.",
        third.step_that_is_missing,
    ),
    Family(
        "switch-becomes-two-functions-mixed",
        "A function with a switch becomes two functions without one.",
        second.switch_becomes_two,
    ),
    Family(
        "bracket-without-a-partner",
        "The place of the first bracket is found that has no partner of its kind.",
        third.bracket_alone,
    ),
    Family(
        "one-leaves-while-all-are-told-greek",
        "A listener leaves while the news goes round, and nobody may miss it.",
        second.leaves_while_told,
    ),
    Family(
        "removed-option",
        "Which version removed an option, and which only plans to.",
        first.removed,
    ),
    Family(
        "address-in-a-net-mixed",
        "An address belongs to a net when their first bits are the same.",
        third.address_in_net,
    ),
    Family(
        "join-spans",
        "Spans of time that touch or overlap become one.",
        first.spans,
    ),
    Family(
        "one-many-and-none-greek",
        "A number and its noun are written as Greek grammar wants it.",
        second.counted_in_greek,
    ),
    Family(
        "rights-that-come-from-others",
        "A role takes rights over from other roles, and one is taken away.",
        third.rights_through_others,
    ),
)
FAMILIES: Families = tuple(family.build for family in SEALED)
