"""When a change waits for somebody, and when its trial is over without an answer. The decisions are
those of the real gate."""

from __future__ import annotations

from dataclasses import replace

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.evidence import NOT_NOW, WAITS, Fault
from harness_eval.gate.trial import PRIVATE, PROTECTED, REGRESSION, SEALED
from harness_evolve.prove.prover import waits_for_somebody, wants_second_look
from tests.harness_eval.gate.gate_kit import (
    POLICY,
    SAID,
    Change,
    World3,
    both,
    saving_trial,
    with_facts,
)
from tests.harness_eval.gate.test_gate_table import once_less, second
from tests.harness_eval.stats.synthetic import SAME


def missing(*stages: str, code: str = WAITS) -> Change:
    faults = tuple(Fault(stage, code, "not yet") for stage in stages)
    return lambda found: replace(found, faults=faults)


UNSEEN = missing(PRIVATE, SEALED)
NOBODY_ASKED = with_facts(critics=())
WEAK = with_facts(critics=(replace(SAID, level=0),))
UNCLEAR = with_facts(critics=(replace(SAID, answer="Both look fine to me."),))
NEW_RIGHTS = with_facts(is_new=True, asks_for=("network",))


@pytest.mark.parametrize(
    ("change", "waits"),
    [
        (both(UNSEEN, NOBODY_ASKED), True),
        (both(UNSEEN, WEAK), True),
        (both(UNSEEN, NOBODY_ASKED, NEW_RIGHTS), True),
        (NEW_RIGHTS, True),
        (missing(REGRESSION, code=NOT_NOW), True),
        # Nobody can close these any more, because there is no second trial.
        (UNSEEN, False),
        (both(UNSEEN, UNCLEAR), False),
        (both(UNSEEN, NEW_RIGHTS), False),
        (both(missing(REGRESSION, PRIVATE, SEALED), NOBODY_ASKED), False),
    ],
)
def test_a_change_waits_only_for_what_somebody_else_can_give(change: Change, waits: bool) -> None:
    found = decide(change(saving_trial()), POLICY)
    assert found.decision == "defer"
    assert waits_for_somebody({"decision": found.to_json()}) == waits, found.codes


NOTHING_TRIED_AGAIN = missing(PROTECTED, PRIVATE, SEALED)


@pytest.mark.parametrize(
    ("change", "wanted"),
    [
        (once_less(both(NOTHING_TRIED_AGAIN, NOBODY_ASKED)), True),
        (once_less(NOTHING_TRIED_AGAIN), True),
        # It was tried a second time, and there is no third.
        (once_less(both(second(9, 9), UNSEEN, NOBODY_ASKED)), False),
        (once_less(both(second(9, 9, incidents=2), UNSEEN, NOBODY_ASKED)), False),
        # Every protected task was solved as often as before.
        (both(NOTHING_TRIED_AGAIN, NOBODY_ASKED), False),
    ],
)
def test_a_second_look_is_paid_for_only_when_it_can_help(change: Change, wanted: bool) -> None:
    said = {"decision": decide(change(saving_trial()), POLICY).to_json()}
    assert wants_second_look(said) == wanted
    # As long as it is missing nobody else is asked, and nobody waits for them.
    assert not (wanted and waits_for_somebody(said))


def test_nobody_pays_for_a_second_look_when_there_is_no_gain() -> None:
    change = once_less(both(NOTHING_TRIED_AGAIN, NOBODY_ASKED))
    found = decide(change(saving_trial(World3(seen=SAME))), POLICY)
    assert {"DEFER_PROTECTED_AGAIN", "DEFER_GAIN_NOT_PROVEN"} <= set(found.codes)
    assert not wants_second_look({"decision": found.to_json()})


def test_a_gain_that_was_not_proven_waits_for_no_critic() -> None:
    found = decide(both(UNSEEN, NOBODY_ASKED)(saving_trial(World3(seen=SAME))), POLICY)
    assert {"DEFER_CRITIC_MISSING", "DEFER_GAIN_NOT_PROVEN"} <= set(found.codes)
    assert not waits_for_somebody({"decision": found.to_json()})
