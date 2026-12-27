"""What holds for every decision (plan §10.3, §11.4, H11 point 6): the same evidence gives the same
bytes, a change without an effect rarely passes, and who has the last word."""

from __future__ import annotations

import math
import random
from collections.abc import Iterator
from dataclasses import replace

import pytest
from harness_eval.gate.decide import decide
from harness_eval.gate.decision import MOST_LETTERS, passed, shown
from harness_eval.gate.evidence import KEPT_BACK, WAITS, Evidence, Fault
from harness_eval.gate.facts import parse
from harness_eval.gate.trial import CANDIDATE, PRIVATE, REGRESSION, REPAIR, SEALED
from harness_eval.stats import bounds
from harness_protocol.canonical import canonical_json
from tests.harness_eval.gate.gate_kit import (
    POLICY,
    SAID,
    SHAPES,
    World3,
    receipt,
    repair_trial,
    saving_trial,
    with_facts,
    with_rows,
)
from tests.harness_eval.stats.synthetic import SAME, Truth, World

EXPERIMENTS = 400


@pytest.fixture
def few_draws(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """A tenth of the random draws behind each bound, which only makes the bounds wider. It is a
    number and no function, and every draw is a real one."""
    monkeypatch.setattr(bounds, "DRAWS", 999)
    bounds._kept.cache_clear()
    yield
    bounds._kept.cache_clear()


def _shuffled(found: Evidence, seed: str) -> Evidence:
    chance = random.Random(seed)
    mixed = {name: chance.sample(rows, len(rows)) for name, rows in found.rows.items()}
    return replace(found, rows={name: tuple(rows) for name, rows in mixed.items()})


def test_the_same_evidence_gives_the_same_bytes() -> None:
    found = saving_trial()
    first = canonical_json(decide(found, POLICY).to_json())
    assert canonical_json(decide(found, POLICY).to_json()) == first
    assert canonical_json(decide(_shuffled(found, "again"), POLICY).to_json()) == first
    other = decide(with_facts(base_is_live=False)(found), POLICY)
    assert other.evidence_sha256 != decide(found, POLICY).evidence_sha256


def test_what_a_change_of_the_program_brings_is_seen_by_whoever_merges_it() -> None:
    """It comes with tests, and all code of the program has the rights of the program already."""
    more = with_facts(asks_for=("runs: packages/x/test/more.test.ts",), is_core=True)
    found = decide(more(saving_trial()), POLICY)
    [rights] = [one for one in found.checks if one.check == "rights"]
    assert (rights.state, rights.code) == ("passed", "PASS")
    assert "packages/x/test/more.test.ts" in rights.text
    # A plugin that needs a merge too is a part with rights of its own.
    plugin = with_facts(asks_for=("runs: more.mjs",), trust_ring="ring_1", conformance=receipt())
    refused = decide(plugin(saving_trial()), POLICY)
    [rights] = [one for one in refused.checks if one.check == "rights"]
    assert (rights.state, rights.code) == ("failed", "REJECT_MORE_RIGHTS")


def test_a_decision_and_a_check_have_no_truth_value() -> None:
    """`if decision` would let a reject and a defer pass."""
    found = decide(saving_trial(), POLICY)
    with pytest.raises(TypeError, match="compare its word"):
        bool(found)
    with pytest.raises(TypeError, match="look at its state"):
        bool(found.checks[0])


@pytest.mark.parametrize("truth", [SAME, Truth(ratio=1.02), Truth(loss=0.05, ratio=0.98)])
def test_a_change_without_an_effect_rarely_passes(truth: Truth, few_draws: None) -> None:
    """Candidates that are no better, some of them a little worse. At most 5% may pass, and two
    standard errors of the simulation. The sealed stage and the critic help nobody here."""
    count = EXPERIMENTS // 2
    accepted = 0
    for number in range(count):
        world = World3(seen=truth, unseen=truth, world=World(success=0.98), seed=f"none-{number}")
        accepted += decide(saving_trial(world), POLICY).decision == "accept"
    assert accepted / count <= 0.05 + 2 * math.sqrt(0.05 * 0.95 / count)


def test_a_change_that_loses_twelve_points_never_passes(few_draws: None) -> None:
    """It is even much cheaper. Speed buys no wrong result."""
    worse = Truth(loss=0.12, ratio=0.4)
    words = []
    for number in range(60):
        world = World3(seen=worse, unseen=worse, world=World(success=0.97), seed=f"worse-{number}")
        words.append(decide(saving_trial(world), POLICY).decision)
    assert "accept" not in words
    assert words.count("reject") > 30


def test_a_gain_that_is_only_there_on_the_open_tasks_does_not_pass() -> None:
    """The change has learned the open tasks by heart."""
    found = decide(saving_trial(World3(unseen=SAME, seed="by heart")), POLICY)
    assert found.decision != "accept"
    states = {check.check: check.state for check in found.checks}
    assert (states["benefit"], states["private"]) == ("passed", states["private"])
    assert states["private"] in ("failed", "open")


def test_a_repair_that_breaks_another_task_does_not_pass() -> None:
    lost = [f"regression-{number}-0" for number in range(4, 14)]
    broken = with_rows(
        REGRESSION, lambda row: row.arm == CANDIDATE and row.task in lost, outcome="failed"
    )
    found = decide(broken(repair_trial()), POLICY)
    assert (found.decision, "REJECT_REGRESSION" in found.codes) == ("reject", True)


def test_of_unseen_tasks_nobody_reads_more_than_one_number() -> None:
    """Neither which tasks were lost, nor why, nor how many of them there are."""
    lost = [f"private-{number}-0" for number in range(0, 30)]
    change = with_rows(
        PRIVATE, lambda row: row.arm == CANDIDATE and row.task in lost, outcome="failed"
    )
    sealed = with_rows(SEALED, lambda row: row.arm == CANDIDATE, outcome="failed")
    said = canonical_json(decide(sealed(change(saving_trial())), POLICY).to_json())
    assert "private-" not in said
    assert "sealed-" not in said
    checks = {check.check: check for check in decide(change(saving_trial()), POLICY).checks}
    assert checks["private"].text == "it did not pass on tasks that nobody has seen"
    assert checks["private"].needed is None


@pytest.mark.parametrize(
    ("ring", "sealed", "switched_on", "decides"),
    [
        ("ring_2a", False, False, "owner"),
        ("ring_2a", True, False, "owner"),
        ("ring_2a", False, True, "owner"),
        ("ring_2a", True, True, "automatic"),
        ("ring_2b", True, True, "owner"),
        ("ring_1", True, True, "owner_merge"),
    ],
)
def test_who_has_the_last_word(ring: str, sealed: bool, switched_on: bool, decides: str) -> None:
    change = with_facts(
        trust_ring=ring, is_sealed=sealed, is_switched_on=switched_on, conformance=receipt()
    )
    found = decide(change(saving_trial()), POLICY)
    assert (found.decision, found.decides) == ("accept", decides)


@pytest.mark.parametrize("ring", ["ring_2a", "ring_2b", "ring_1"])
@pytest.mark.parametrize("level", [0, 1, 2])
def test_what_a_model_may_change_at_each_level(ring: str, level: int) -> None:
    """J3: with level 0 nothing, with level 1 Ring 2, with level 2 the code of Ring 1 too."""
    writer = replace(saving_trial().facts.authors[0], level=level)
    change = with_facts(trust_ring=ring, authors=(writer,), conformance=receipt())
    found = decide(change(saving_trial()), POLICY)
    is_allowed = level >= (2 if ring == "ring_1" else 1)
    assert found.decision == ("accept" if is_allowed else "reject")
    assert ("REJECT_ABILITY_LEVEL" in found.codes) == (not is_allowed)


@pytest.mark.parametrize("ring", ["ring_2a", "ring_2b", "ring_1"])
def test_what_a_critic_has_to_be_able_to(ring: str) -> None:
    needed = 2 if ring == "ring_1" else 1
    for level in (0, 1, 2):
        critics = (replace(SAID, level=level),)
        change = with_facts(trust_ring=ring, critics=critics, conformance=receipt())
        found = decide(change(saving_trial()), POLICY)
        assert found.decision == ("accept" if level >= needed else "defer")


def test_a_shown_repair_is_enough_in_ring_1_only() -> None:
    """One example that failed three times and works three times is a reproduced bug fix."""
    whole = repair_trial()
    stage = whole.trial.stages[REPAIR]
    one = stage.tasks[0].task
    few = with_rows(REPAIR, lambda row: row.task != one, outcome="failed")(whole)
    few = with_facts(expected_fixes=(one,))(few)
    for ring, word in (("ring_1", "accept"), ("ring_2a", "defer"), ("ring_2b", "defer")):
        found = decide(with_facts(trust_ring=ring, conformance=receipt())(few), POLICY)
        assert found.decision == word, found.codes


@pytest.mark.parametrize("is_mended", [True, False])
def test_the_examples_count_before_the_open_suites_have_run(is_mended: bool) -> None:
    """A repair that repairs nothing ends there, and nobody pays for the rest."""
    found = repair_trial()
    if not is_mended:
        found = with_rows(REPAIR, lambda row: row.arm == CANDIDATE, outcome="failed")(found)
    waits = Fault(REGRESSION, WAITS, "the open suites were not run")
    said = decide(replace(found, faults=(waits,)), POLICY)
    states = {check.check: check.state for check in said.checks}
    assert (states["regression"], states["cost"], states["runs"]) == ("open", "open", "open")
    assert (said.decision, states["benefit"]) == (
        ("defer", "passed") if is_mended else ("reject", "failed")
    )


def test_the_open_suites_count_before_the_examples_have_run() -> None:
    waits = Fault(REPAIR, WAITS, "the examples were not run")
    said = decide(replace(repair_trial(), faults=(waits,)), POLICY)
    states = {check.check: check.state for check in said.checks}
    assert (states["regression"], states["cost"], states["benefit"]) == ("passed", "passed", "open")


def test_after_a_fault_of_the_whole_trial_nothing_is_compared() -> None:
    fault = Fault("", KEPT_BACK, "a run is not shown")
    said = decide(replace(repair_trial(), faults=(fault,)), POLICY)
    states = {check.check: check.state for check in said.checks}
    assert {states[name] for name in ("regression", "benefit", "cost")} == {"open"}
    assert (said.decision, states["runs"]) == ("reject", "failed")


def test_a_correlated_critic_is_named() -> None:
    critic = replace(SAID, model_id="cloud/able", is_correlated=True)
    found = decide(with_facts(critics=(critic,))(saving_trial()), POLICY)
    assert found.decision == "accept"
    assert "correlated" in found.checks[-1].text


def test_a_critic_that_is_not_able_enough_does_not_stand_in_the_way_of_one_that_is() -> None:
    weak = replace(SAID, model_id="local/tiny", level=0)
    found = decide(with_facts(critics=(weak, SAID))(saving_trial()), POLICY)
    assert (found.decision, found.checks[-1].state) == ("accept", "passed")
    assert "cloud/critic" in found.checks[-1].text


def test_the_answer_of_the_critic_belongs_to_the_letter_of_the_candidate() -> None:
    answer = '{"A": {"may_be_used": false, "why": "old"}, "B": {"may_be_used": true, "why": ""}}'
    for letter, word in (("A", "reject"), ("B", "accept")):
        critic = replace(SAID, new_is=letter, answer=answer)
        assert decide(with_facts(critics=(critic,))(saving_trial()), POLICY).decision == word


@pytest.mark.parametrize("make", [saving_trial, repair_trial])
def test_the_facts_come_back_as_they_were(make: type) -> None:
    facts = with_facts(conformance=receipt())(make()).facts
    assert parse(facts.to_json()) == facts


def test_a_text_for_a_person_hides_nothing() -> None:
    assert shown("one\ntwo\u202eevil") == "one two<U+202E>evil"
    assert len(shown("α" * 9999)) == MOST_LETTERS
    assert passed("cost", "x", 1 / 3).value == 0.333333


def test_the_shapes_are_what_the_rules_ask_for() -> None:
    assert len(SHAPES[PRIVATE]) >= POLICY.private.families
    assert len(SHAPES[SEALED]) >= POLICY.sealed.families
