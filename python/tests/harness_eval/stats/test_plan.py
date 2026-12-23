"""What is declared before the first run (plan §11.4, H11)."""

import json
from collections.abc import Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.spec import load_task
from harness_eval.stats import (
    Claim,
    ComparisonPlan,
    Metric,
    StatsError,
    Suite,
    TaskFacts,
    Typical,
    from_suites,
    pairs_needed,
)

ROOT = Path(__file__).parents[4]
SHA, OTHER_SHA, RUN = "a" * 64, "b" * 64, "c" * 64
TASKS = (
    TaskFacts("py-bug", "rounding", False),
    TaskFacts("py-bug-gr", "rounding", False),
    TaskFacts("λίστα-αγορών", "λίστες", True),
)
TOKENS = {Metric.TOKENS: Typical((RUN,), {"py-bug": 900, "py-bug-gr": 950.5, "λίστα-αγορών": 4000})}


def plan(**changes: Any) -> ComparisonPlan:
    fields: dict[str, Any] = {
        "claim": Claim.PROMOTION,
        "primary": Metric.TOKENS,
        "baseline": "ours",
        "candidates": ("lean",),
        "noise": (("ours", "ours again"),),
        "suites": (Suite(SHA, TASKS),),
        "repetitions": 3,
        "typical": TOKENS,
        "limit": 4.0,
    }
    return ComparisonPlan(**{**fields, **changes})


def typical(**changes: Any) -> dict[Metric, Typical]:
    values = {**TOKENS[Metric.TOKENS].values, **changes}
    return {Metric.TOKENS: Typical((RUN,), {k: v for k, v in values.items() if v is not None})}


def test_the_table_of_the_plan_follows_from_its_assumptions() -> None:
    """20% of the pairs differ, 5% one-sided, 80% power: about 125, 500 and 3,100."""
    assert [pairs_needed(claim.margin) for claim in Claim] == [124, 495, 3092]
    for claim, printed in zip(Claim, (125, 500, 3100), strict=True):
        assert claim.pairs == printed
        assert pairs_needed(claim.margin) <= printed <= pairs_needed(claim.margin) * 1.02


def test_the_margins_are_ten_five_and_two_points() -> None:
    margins = {claim.label: claim.margin for claim in Claim}
    assert margins == {"promotion": 0.10, "release": 0.05, "public statement": 0.02}


def test_a_margin_needs_so_many_families_even_when_nothing_is_lost() -> None:
    """With 28 families a loss in 10% of them stays unseen with a chance of 0.9**28 = 5.2%."""
    assert 0.9**28 > 0.05 > 0.9**29
    assert [claim.families_at_least() for claim in Claim] == [29, 59, 149]
    assert Claim.PROMOTION.families_at_least(0.025) == 36


def test_more_pairs_that_differ_need_a_larger_sample() -> None:
    assert pairs_needed(0.10, differing=0.4) == 248
    assert pairs_needed(0.10, power=0.9) > pairs_needed(0.10)
    for wrong in ({"margin": 0.0}, {"margin": 0.1, "differing": 0.0}, {"margin": 0.1, "power": 1}):
        with pytest.raises(ValueError):
            pairs_needed(**wrong)


def test_a_plan_keeps_what_was_declared() -> None:
    declared = plan(candidates=("lean", "bold"), target=0.85, looks=2)
    assert declared.arms == ("ours", "lean", "bold", "ours again")
    assert declared.target == 0.85
    assert declared.tasks == ("py-bug", "py-bug-gr", "λίστα-αγορών")
    assert declared.facts["λίστα-αγορών"] == TASKS[2]
    assert declared.suite_of["py-bug"] == SHA


@pytest.mark.parametrize(
    "changes",
    [
        {"candidates": ()},
        {"candidates": ("lean", "lean")},
        {"candidates": ("ours",)},
        {"candidates": ("",)},
        {"repetitions": 0},
        {"repetitions": True},
        {"suites": ()},
        {"suites": (Suite(SHA, TASKS), Suite(SHA, (TaskFacts("x", "x", False),)))},
        {"suites": (Suite(SHA, TASKS), Suite(OTHER_SHA, TASKS[:1]))},
        {"target": 1.01},
        {"target": 0.0},
        {"target": float("nan")},
        {"looks": 0},
        {"looks": 1.5},
        {"noise": (("ours", "lean"),)},
        {"noise": (("ours", "ours"),)},
        {"noise": (("somebody", "somebody again"),)},
        {"noise": (("lean", "lean again"),)},
        {"noise": (("ours", "x"), ("lean", "x"))},
        {"claim": "promotion"},
        {"primary": "tokens"},
        {"limit": 4.01},
        {"limit": 1.0},
        {"limit": float("nan")},
        {"limit": True},
        {"typical": {}},
        {"typical": {Metric.SUCCESS: TOKENS[Metric.TOKENS], **TOKENS}},
        {"typical": typical(**{"py-bug": None})},
        {"typical": typical(**{"somebody else": 5})},
        {"left_out": {"py-bug": ""}},
        {"left_out": {"nobody": "it is broken"}},
        {"left_out": {task.task: "too hard" for task in TASKS}},
        {"allowed": {Metric.COST: 1.2}},
    ],
)
def test_a_wrong_plan_is_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(StatsError) as caught:
        plan(**changes)
    assert caught.value.code == "ERR_STATS_PLAN"


@pytest.mark.parametrize(
    "wrong",
    [
        lambda: Suite("abc", TASKS),
        lambda: Suite(SHA, ()),
        lambda: Suite(SHA, (TASKS[0], TASKS[0])),
        lambda: TaskFacts("", "family", False),
        lambda: TaskFacts("task", "", False),
        lambda: TaskFacts("task", "family", None),  # type: ignore[arg-type]
        lambda: Typical(("yesterday",), {"task": 5}),
        lambda: Typical((), {"task": 5}),
        lambda: Typical((RUN, RUN), {"task": 5}),
        lambda: Typical(RUN, {"task": 5}),  # type: ignore[arg-type]
        lambda: Typical((RUN,), {}),
        lambda: Typical((RUN,), {"task": 0}),
        lambda: Typical((RUN,), {"task": -1}),
        lambda: Typical((RUN,), {"task": float("inf")}),
        lambda: Typical((RUN,), {"task": True}),
        lambda: Typical((RUN,), {"": 5}),
    ],
)
def test_a_wrong_fact_is_refused(wrong: Any) -> None:
    with pytest.raises(StatsError) as caught:
        wrong()
    assert caught.value.code == "ERR_STATS_PLAN"


def test_success_as_primary_must_say_what_it_may_cost() -> None:
    """There is no silent default: both numbers are declared, and both need typical values."""
    values = {task.task: 5.0 for task in TASKS}
    both = {Metric.TOKENS: Typical((RUN,), values), Metric.COST: Typical((RUN,), values)}
    allowed = {Metric.TOKENS: 1.2, Metric.COST: 1.1}
    wrong: dict[str, Any]
    declared = plan(primary=Metric.SUCCESS, typical=both, allowed=allowed)
    assert declared.judged == {Metric.COST: 1.1, Metric.TOKENS: 1.2}
    assert plan(target=0.85).judged == {Metric.TOKENS: 0.85}
    for wrong in (
        {"allowed": {}},
        {"allowed": {Metric.TOKENS: 1.2}},
        {"allowed": {**allowed, Metric.COST: 0.9}},
        {"allowed": {**allowed, Metric.COST: float("inf")}},
        {"allowed": {**allowed, Metric.SUCCESS: 1.0}},
        {"typical": TOKENS},
        {"target": 0.85},
    ):
        with pytest.raises(StatsError) as caught:
            plan(**{"primary": Metric.SUCCESS, "typical": both, "allowed": allowed, **wrong})
        assert caught.value.code == "ERR_STATS_PLAN"


def test_two_writings_of_one_greek_name_are_one_name() -> None:
    composed, split = "μνήμη", "μνη\u0301μη"
    suite = Suite(SHA, (TaskFacts(split, split, False),))
    declared = plan(suites=(suite,), typical={Metric.TOKENS: Typical((RUN,), {split: 7})})
    assert declared.tasks == (composed,)
    assert declared.facts[composed].family == composed
    assert declared.typical[Metric.TOKENS].values == {composed: 7}
    with pytest.raises(StatsError):
        Suite(SHA, (TaskFacts(composed, "a", False), TaskFacts(split, "b", False)))


def test_a_plan_without_a_noise_band_can_be_written_but_says_so() -> None:
    assert plan(noise=()).noise == ()


def test_a_task_that_is_left_out_needs_a_reason_and_stays_visible() -> None:
    part = plan(left_out={"py-bug-gr": "its grader is broken"})
    assert part.tasks == ("py-bug", "λίστα-αγορών")
    assert part.to_json()["left_out"] == {"py-bug-gr": "its grader is broken"}
    assert not part.is_complete
    assert plan().is_complete


def test_the_digest_covers_every_declared_value_and_no_order() -> None:
    first = plan()
    assert len(first.digest()) == 64
    turned = plan(suites=(Suite(SHA, tuple(reversed(TASKS))),))
    assert turned.digest() == first.digest()
    others = [
        plan(claim=Claim.RELEASE),
        plan(baseline="theirs", noise=()),
        plan(noise=()),
        plan(candidates=("lean", "bold")),
        plan(repetitions=4),
        plan(limit=3.9),
        plan(target=0.9),
        plan(looks=2),
        plan(typical=typical(**{"py-bug": 901})),
        plan(typical={Metric.TOKENS: replace(TOKENS[Metric.TOKENS], runs=(SHA,))}),
        plan(typical={Metric.TOKENS: replace(TOKENS[Metric.TOKENS], runs=(SHA, RUN))}),
        plan(left_out={"py-bug": "a reason"}),
        plan(left_out={"py-bug": "another reason"}),
        plan(suites=(Suite(OTHER_SHA, TASKS),)),
        plan(suites=(Suite(SHA, (replace(TASKS[0], protected=True), *TASKS[1:])),)),
        plan(suites=(Suite(SHA, (replace(TASKS[0], family="other"), *TASKS[1:])),)),
    ]
    assert len({item.digest() for item in [first, *others]}) == len(others) + 1


def test_the_plan_says_how_families_are_weighted() -> None:
    data = json.loads(json.dumps(plan().to_json()))
    assert data["weighting"] == "every family counts once"
    assert data["claim"] == {"label": "promotion", "margin": 0.1, "pairs": 125}


@dataclass(frozen=True)
class _Task:
    spec: TaskSpec


@dataclass(frozen=True)
class _Loaded:
    """The shape of a suite as the runner loads it."""

    digest: str
    tasks: Sequence[_Task]


def test_the_facts_come_from_the_manifests_of_the_real_suites() -> None:
    folders = {
        name: sorted((ROOT / "evals" / name / "tasks").iterdir()) for name in ("dev", "frozen")
    }
    loaded = [
        _Loaded(digest * 64, [_Task(load_task(folder)) for folder in folders[name]])
        for digest, name in (("1", "dev"), ("2", "frozen"))
    ]
    dev, frozen = from_suites(loaded)
    assert (dev.sha256, frozen.sha256) == ("1" * 64, "2" * 64)
    for suite, name in ((dev, "dev"), (frozen, "frozen")):
        assert {task.task for task in suite.tasks} == {folder.name for folder in folders[name]}
        for task in suite.tasks:
            text = (ROOT / "evals" / name / "tasks" / task.task / "task.toml").read_text()
            assert f'family = "{task.family}"' in text
            assert f"protected = {str(task.protected).lower()}" in text
    assert any(task.protected for task in dev.tasks + frozen.tasks)
