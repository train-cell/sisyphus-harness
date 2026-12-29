"""What the tests of the gate share: whole trials with attempts whose truth is known.

Nothing of the gate or of the statistics is replaced. The attempts come from the worlds of
`stats/synthetic.py`, and the tests of `test_gate_runs.py` make theirs with the real arena.
"""

from __future__ import annotations

import hashlib
import random
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Any

from harness_eval.arena.limits import Limits
from harness_eval.gate.again import second_look
from harness_eval.gate.evidence import Evidence
from harness_eval.gate.facts import (
    PRIVATE_LOOK,
    SEALED_LOOK,
    Author,
    Conformance,
    Facts,
    Look,
    Registration,
    Said,
)
from harness_eval.gate.policy import load
from harness_eval.gate.trial import (
    AGAIN,
    ARMS,
    BASELINE,
    CANDIDATE,
    FIX,
    PRIVATE,
    PROTECTED,
    REGRESSION,
    REPAIR,
    SEALED,
    Stage,
    Trial,
    version_of,
)
from harness_eval.stats import AttemptRow, Suite, TaskFacts
from tests.harness_eval.stats.synthetic import (
    OPEN_SUITE,
    SAME,
    Truth,
    World,
    renumbered,
    rows_of,
    run_named,
)

POLICY = load()
OLD, NEW = "a" * 64, "b" * 64
JUDGE, PYTHON = "c" * 64, "d" * 64
# When the kernel has counted a look.
ASKED = "2026-12-24T09:00:00.000Z"
CANDIDATE_ID = "cand-1"
AFTER = '{"A": {"may_be_used": true, "why": "ok"}, "B": {"may_be_used": true, "why": "ok"}}'
# A whole answer to the question of this trial, of a critic that is able and has written nothing.
SAID = Said(
    model_id="cloud/critic",
    level=2,
    is_correlated=False,
    is_of_this_trial=True,
    has_ended=True,
    is_whole=True,
    new_is="B",
    answer=AFTER,
)
# Nobody fails by bad luck here, so the truth of a candidate alone decides.
SURE = World(success=1.0, noise=0.2, taste=0.05, limit=4.0)
CHEAPER = Truth(ratio=0.6)
SHAPES: Mapping[str, Sequence[int]] = {
    REGRESSION: OPEN_SUITE,
    REPAIR: (1,) * 12,
    PRIVATE: (1,) * 80,
    SEALED: (1,) * 12,
}
REPETITIONS = {REGRESSION: 4, REPAIR: 3, PRIVATE: 5, SEALED: 3}

type Change = Callable[[Evidence], Evidence]


@dataclass(frozen=True)
class World3:
    """The truth of the candidate, which may be another one on tasks that nobody has seen."""

    seen: Truth = CHEAPER
    unseen: Truth | None = None
    world: World = SURE
    seed: str = "gate"

    def of(self, stage: str) -> Truth:
        return self.seen if stage == REGRESSION or self.unseen is None else self.unseen


def suite_of(stage: str, shape: Sequence[int], protected: Sequence[int] = ()) -> Suite:
    """Every stage has tasks and families of its own."""
    tasks = [
        TaskFacts(f"{stage}-{family}-{part}", f"{stage}-family-{family}", family in protected)
        for family, size in enumerate(shape)
        for part in range(size)
    ]
    return Suite(run_named(f"suite {stage}"), tuple(tasks))


def limits_of(suite: Suite) -> Limits:
    return {task.task: {"time_limit_s": 60, "token_limit": 10_000_000} for task in suite.tasks}


def arm_with(sha256: str | None) -> dict[str, Any]:
    """The harness with one version of the part, as the driver declares it."""
    folder = hashlib.sha256(f"{sha256}".encode()).hexdigest()[:32]
    command = ["harness", "run", "--part", f"/parts/{folder}"]
    return {"version": version_of("ours-1", sha256), "command": command, "model_id": "local/tiny"}


def stage_of(stage: str, *, protected: Sequence[int] = ()) -> Stage:
    suite = suite_of(stage, SHAPES[stage], protected)
    return Stage((suite,), (limits_of(suite),), REPETITIONS[stage], seed=7)


def attempts(
    stage: str,
    declared: Stage,
    arms: Mapping[str, Truth],
    world: World,
    run: str,
    seed: str,
    *,
    shape: Sequence[int] | None = None,
) -> tuple[AttemptRow, ...]:
    """The rows of a made-up world under the names of this stage."""
    suite = declared.suites[0]
    made = rows_of(random.Random(seed), shape or SHAPES[stage], arms, world, declared.repetitions)
    names = dict(zip(dict.fromkeys(row.task for row in made), suite.tasks, strict=True))
    return tuple(
        replace(
            row,
            task=names[row.task].task,
            family=names[row.task].family,
            protected=names[row.task].protected,
            run=run_named(run),
            suite_sha256=suite.sha256,
        )
        for row in made
    )


@lru_cache(maxsize=512)
def saving_trial(what: World3 = World3()) -> Evidence:
    """A change that says it needs fewer tokens, with everything that the gate asks for."""
    return _trial("tokens", what, (REGRESSION, PRIVATE, SEALED))


@lru_cache(maxsize=512)
def repair_trial(what: World3 = World3(seen=SAME)) -> Evidence:
    """A change that puts a weakness right: its examples fail before it and work after it."""
    found = _trial(FIX, what, (REGRESSION, REPAIR, PRIVATE, SEALED))
    rows = tuple(
        replace(row, outcome="solved" if row.arm == CANDIDATE else "failed")
        for row in found.rows[REPAIR]
    )
    fixes = tuple(task.task for task in found.trial.stages[REPAIR].tasks[:2])
    facts = replace(found.facts, expected_fixes=fixes)
    return replace(found, facts=facts, rows={**found.rows, REPAIR: rows})


def _trial(benefit: str, what: World3, names: Sequence[str]) -> Evidence:
    stages = {name: stage_of(name, protected=(0, 1)) for name in names}
    protected = stages[REGRESSION].only(lambda task: task.protected)
    stages[PROTECTED] = replace(protected, repetitions=POLICY.protected.repetitions)
    measured = [name for name in names if name in (REGRESSION, PRIVATE)]
    trial = Trial(
        candidate_id=CANDIDATE_ID,
        artifact_id="skill.short-answers",
        candidate_sha256=NEW,
        baseline_sha256=OLD,
        benefit=benefit,
        money_unknown=False,
        policy_sha256=POLICY.sha256,
        judge_sha256=JUDGE,
        python_sha256=PYTHON,
        arms={name: arm_with(NEW if name == CANDIDATE else OLD) for name in ARMS},
        usual={name: (run_named(f"{what.seed} usual {name}"),) for name in measured},
        stages=stages,
    )
    rows, usual = {}, {}
    for name in names:
        stage = stages[name]
        arms = {BASELINE: SAME, AGAIN: SAME, CANDIDATE: what.of(name)}
        seed = f"{what.seed}:{name}"
        rows[name] = attempts(name, stage, arms, what.world, seed, seed)
        if name in measured:
            seed = f"{what.seed} usual {name}"
            usual[name] = attempts(name, stage, {BASELINE: SAME}, what.world, seed, seed)
    rows[PROTECTED] = _tried_again(trial, rows[REGRESSION], what)
    return Evidence(trial, rows, usual, (), ("e" * 64,), facts=facts_for(trial))


def _tried_again(trial: Trial, first: Sequence[AttemptRow], what: World3) -> tuple[AttemptRow, ...]:
    """The second look at the protected tasks that the first one has made suspects. How often a
    family is solved is drawn anew, because the worlds do not say what they have drawn."""
    found: list[AttemptRow] = []
    for task in second_look(trial, first).tasks:
        rng = random.Random(f"{what.seed}:{PROTECTED}:{task.task}")
        arms = {BASELINE: SAME, CANDIDATE: what.seen}
        made = rows_of(rng, (1,), arms, what.world, POLICY.protected.repetitions)
        solved = {arm: sum(row.solved for row in made if row.arm == arm) for arm in arms}
        found += tried_again(task.task, solved[BASELINE], solved[CANDIDATE])
    return tuple(found)


def tried_again(task: str, old: int, new: int, *, incidents: int = 0) -> tuple[AttemptRow, ...]:
    """The second look at one protected open task, with so many attempts of each version solved.
    The last ones of the new version are incidents of ours."""
    often = POLICY.protected.repetitions
    found: list[AttemptRow] = []
    for number in range(often):
        for arm, solved in ((BASELINE, old), (CANDIDATE, new)):
            incident = arm == CANDIDATE and number >= often - incidents
            row = AttemptRow(
                task=task,
                family=f"{REGRESSION}-family-{task.split('-')[1]}",
                protected=True,
                repetition=number,
                run=run_named(PROTECTED),
                attempt=len(found) + 1,
                arm=arm,
                outcome="crashed" if incident else "solved" if number < solved else "failed",
                incident=incident,
                cost_usd=0.01,
                tokens=1000,
                time_ms=1000,
                suite_sha256=run_named(f"suite {REGRESSION}"),
                isolation=None,
            )
            found.append(row)
    return tuple(found)


def facts_for(trial: Trial, **changes: Any) -> Facts:
    """A skill that an able model has changed. The owner has switched on nothing."""
    looks = tuple(
        Look(trial.experiment_id, split, trial.stages[name].suites[0].sha256, NEW, ASKED)
        for name, split in ((PRIVATE, PRIVATE_LOOK), (SEALED, SEALED_LOOK))
        if name in trial.stages
    )
    facts = Facts(
        candidate_id=trial.candidate_id,
        artifact_id=trial.artifact_id,
        trust_ring="ring_2a",
        is_new=False,
        is_core=False,
        candidate_sha256=trial.candidate_sha256,
        baseline_sha256=trial.baseline_sha256,
        ring0=(),
        base_is_live=True,
        is_whole=True,
        way_back=True,
        asks_for=(),
        expected_fixes=("example",),
        authors=(Author("cloud/able", 2),),
        is_sealed=False,
        is_switched_on=False,
        conformance=None,
        registration=Registration(
            experiment_id=trial.experiment_id,
            primary_outcome=trial.benefit,
            margin=POLICY.regression.margin,
            max_attempts=10_000,
            scorer_sha256=trial.judge_sha256,
            registered_utc="2026-12-24T08:00:00.000Z",
            candidate_id=trial.candidate_id,
        ),
        runs=(),
        looks=looks,
        critics=(SAID,),
    )
    return replace(facts, **changes)


def receipt(**changes: Any) -> Conformance:
    return replace(Conformance(NEW, 30, 30, 12, 12), **changes)


def with_facts(**changes: Any) -> Change:
    return lambda found: replace(found, facts=replace(found.facts, **changes))


def with_trial(**changes: Any) -> Change:
    """Another declaration, registered and looked at like the first one."""

    def changed(found: Evidence) -> Evidence:
        trial = replace(found.trial, **changes)
        kept = {
            name: getattr(found.facts, name)
            for name in ("expected_fixes", "trust_ring", "conformance", "critics")
        }
        return replace(found, trial=trial, facts=facts_for(trial, **kept))

    return changed


def with_stage(name: str, **changes: Any) -> Change:
    def changed(found: Evidence) -> Evidence:
        stage = replace(found.trial.stages[name], **changes)
        return with_trial(stages={**found.trial.stages, name: stage})(found)

    return changed


def with_rows(
    name: str, picked: Callable[[AttemptRow], bool], *, usual: bool = False, **changes: Any
) -> Change:
    """The rows with other values wherever `picked` says so. At least one has to change."""

    def changed(found: Evidence) -> Evidence:
        rows = found.usual[name] if usual else found.rows[name]
        assert any(map(picked, rows)), "no row was changed"
        after = tuple(replace(row, **changes) if picked(row) else row for row in rows)
        if usual:
            return replace(found, usual={**found.usual, name: after})
        return replace(found, rows={**found.rows, name: after})

    return changed


def without_rows(name: str, picked: Callable[[AttemptRow], bool]) -> Change:
    def changed(found: Evidence) -> Evidence:
        after = tuple(renumbered(row for row in found.rows[name] if not picked(row)))
        assert 0 < len(after) < len(found.rows[name])
        return replace(found, rows={**found.rows, name: after})

    return changed


def both(*changes: Change) -> Change:
    def changed(found: Evidence) -> Evidence:
        for change in changes:
            found = change(found)
        return found

    return changed
