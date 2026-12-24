"""One batch of comparisons, made by the real arena and judged by `harness_eval.stats` (plan §11.3,
§11.4, H11 points 1, 2, 4, 5 and 6).

A batch is declared before its first run: the experiment is registered in the kernel with its
hypothesis, primary outcome, margin, maximum attempts, stopping rule and the digest of the judge.
Then all arms take turns on every task. The arm of all off runs twice, so that the noise band is
seen. The verdicts are the statistics' own: this module only builds the rows and the plan.
"""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal

from harness_eval.arena.adapters import Arm
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.finished import Finished, read_finished
from harness_eval.arena.guard import code_digest
from harness_eval.arena.limits import limits_of, with_limits
from harness_eval.arena.plan import RunLabels, RunSettings
from harness_eval.arena.record import arena_runs
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import run_suite
from harness_eval.arena.task import Suite
from harness_eval.gate.evidence import rows_of
from harness_eval.gate.trial import BASELINE
from harness_eval.stats import (
    AttemptRow,
    Claim,
    ComparisonPlan,
    Evaluation,
    Metric,
    Typical,
    evaluate,
    from_suites,
    typical_values,
)
from harness_protocol.canonical import canonical_sha256
from harness_protocol.client import KernelClient
from harness_protocol.decode import encode_named

from harness_evolve.clock import Clock, utc_text
from harness_evolve.flaglab.arm import FLAGS_SLOT, FlagArm, config_of
from harness_evolve.flaglab.fires import sink
from harness_evolve.observe.record import Json

AGAIN: Final = "baseline-again"
# The most that one attempt may cost, as a factor of what the usual attempt of its task costs.
LIMIT: Final = 3.0
# How much more tokens and time a solved task may take, and still be a gain in success.
ALLOWED: Final = 1.25
# A promotion claim: a loss of ten points is excluded. Its pairs and families are the smallest that
# the statistics allow for it (`harness_eval.stats.plan.Claim`).
CLAIM: Final = Claim.PROMOTION
# Repetitions of every task. Three is the least that the statistics accept (`MIN_REPETITIONS`).
REPEAT: Final = 3
# A run that is not valid is regraded and run again this many times, as the gate does it.
TRIES_MORE: Final = 2
HYPOTHESIS: Final = (
    "a set of flags gives more solved tasks than all flags off, beyond the noise band"
)
STOPPING: Final = "every task of the suite, every repetition, then the statistics decide"


@dataclass(frozen=True)
class Ground:
    """One model's arm and suite, and how the arena runs them on this computer."""

    system: KernelClient
    # The trial folder of the search: the batches are in it, one folder for each.
    folder: Path
    clock: Clock
    model_id: str
    arm: Json
    suite: Suite
    seed: int
    repeat: int
    allow_live: bool
    # What one attempt may use at most, from the share of the budget that its batch has.
    tokens_each: int | None
    stops: Callable[[], str | None]


def batch_key(ground: Ground, sets: Mapping[str, frozenset[str]], usual: str | None) -> str:
    """The name of a batch: the digest of everything that it is compared by. The same declaration
    gives the same name, so the runs that ended are found and not made again."""
    declared = {
        "model_id": ground.model_id,
        "arm": ground.arm,
        "sets": {name: sorted(on) for name, on in sorted(sets.items())},
        "seed": ground.seed,
        "repeat": ground.repeat,
        "suite_sha256": ground.suite.digest,
        "judge_sha256": code_digest(),
        "usual": usual,
    }
    return "b-" + canonical_sha256(declared)[:24]


def usual(ground: Ground) -> dict[Metric, Typical]:
    """What one attempt of each task usually costs: the baseline alone, before any comparison. The
    limits of the batches come from it, as the gate takes them (docs/guides/PROMOTION.md)."""
    folder = ground.folder / usual_name(ground)
    rows = _run(ground, folder, {BASELINE: frozenset()}, usual_name(ground), None)
    return {
        Metric.TOKENS: typical_values(rows, BASELINE, Metric.TOKENS),
        Metric.TIME: typical_values(rows, BASELINE, Metric.TIME),
    }


def compare(
    ground: Ground,
    sets: Mapping[str, frozenset[str]],
    candidates: Sequence[str],
    typical: Mapping[Metric, Typical],
    usual_key: str,
) -> Evaluation:
    """All candidate sets against the baseline (all off in the search), in one plan. One plan means
    one correction for all of them (H11 point 5). The second baseline is the noise pair."""
    key = batch_key(ground, sets, usual_key)
    experiment = "exp-" + key[2:]
    rows = _run(ground, ground.folder / key, sets, experiment, typical)
    plan = ComparisonPlan(
        claim=CLAIM,
        primary=Metric.SUCCESS,
        baseline=BASELINE,
        candidates=tuple(candidates),
        noise=((BASELINE, AGAIN),),
        suites=from_suites([ground.suite]),
        repetitions=ground.repeat,
        typical=dict(typical),
        limit=LIMIT,
        allowed={Metric.TOKENS: ALLOWED, Metric.TIME: ALLOWED},
        money_unknown=True,
    )
    return evaluate(rows, plan)


def _run(
    ground: Ground,
    folder: Path,
    sets: Mapping[str, frozenset[str]],
    experiment: str,
    typical: Mapping[Metric, Typical] | None,
) -> list[AttemptRow]:
    """Registers the experiment (for a comparison), runs every arm on every task, and tells the
    kernel the ends. A stop of the search is raised as it is, and the same call goes on later."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if typical is not None:
        _register(ground, experiment, len(sets), folder)
    arms = _arms(ground, folder, sets, experiment)
    suite = _limited(ground, ground.suite, typical)
    tmp_base = Path(tempfile.gettempdir()) / f"flaglab-{os.getuid()}"
    tmp_base.mkdir(mode=0o700, parents=True, exist_ok=True)
    purpose: Literal["baseline", "candidate"] = "candidate" if typical is not None else "baseline"
    # Only a comparison is registered as an experiment; the usual run is not one (the gate does so).
    labels = RunLabels(
        suite.root.name, purpose=purpose, experiment_id=experiment if typical else None
    )
    # The arena's journal is directly in the batch folder, where the engine reads it.
    found = _execute(ground, suite, arms, folder, labels, tmp_base)
    # The statistics read the facts of the suite (family, protection), which the arena suite lacks.
    (facts,) = from_suites([suite])
    return list(rows_of(found, facts))


def _execute(
    ground: Ground,
    suite: Suite,
    arms: Sequence[Arm],
    out: Path,
    labels: RunLabels,
    tmp_base: Path,
) -> Finished:
    """Runs until the arena says the run is valid. Its ends are told to the kernel afterwards."""
    settings = RunSettings(seed=ground.seed, repeat=ground.repeat)
    for attempt in range(TRIES_MORE + 1):
        if attempt:
            regrade(suite, out, dict(os.environ))
        summary = run_suite(
            suite,
            arms,
            out=out,
            settings=settings,
            labels=labels,
            allow_live=frozenset(arm.name for arm in arms) if ground.allow_live else frozenset(),
            tmp_base=tmp_base,
            host_env=dict(os.environ),
            began=lambda header: _began(ground.system, header),
            stops=ground.stops,
        )
        if summary.valid:
            break
    else:
        raise ArenaError("ERR_RUN_INVALID", "the run is not valid after its tries; run it again")
    found = read_finished(out, [task.spec.id for task in suite.tasks])
    _say_ends(ground.system, out, found)
    return found


def _register(ground: Ground, experiment: str, arms: int, folder: Path) -> None:
    """Before the first run: the kernel holds what is compared and what would count as a win."""
    wish: Json = {
        "command_id": f"{experiment}.register",
        "experiment_id": experiment,
        "hypothesis": HYPOTHESIS,
        "primary_outcome": Metric.SUCCESS.value,
        "margin": CLAIM.margin,
        "max_attempts": len(ground.suite.tasks) * ground.repeat * arms,
        "stopping_rule": STOPPING,
        "scorer_sha256": code_digest(),
        "registered_utc": utc_text(ground.clock.now()),
        "verdict": None,
    }
    ground.system.call("arena.register_experiment", wish)


def _arms(
    ground: Ground, folder: Path, sets: Mapping[str, frozenset[str]], experiment: str
) -> list[Arm]:
    """One arm for each set. Its file of flags is written before the arm can read it."""
    made = []
    for name, on in sorted(sets.items()):
        config = folder / "configs" / f"{name}.json"
        config.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        config.write_text(json.dumps(config_of(sorted(on)), sort_keys=True), encoding="utf-8")
        argv = [str(config) if word == FLAGS_SLOT else str(word) for word in ground.arm["command"]]
        note = sink(
            ground.system,
            model_id=ground.model_id,
            experiment_id=experiment,
            arm=name,
            folder=folder,
        )
        adapter = FlagArm(argv, str(ground.arm["usage_dialect"]), sorted(on), note)
        version = f"{ground.arm['version']}+{canonical_sha256(config_of(sorted(on)))[:12]}"
        made.append(Arm(name, version, adapter, None, ground.model_id, bool(ground.arm["local"])))
    return made


def _limited(ground: Ground, suite: Suite, typical: Mapping[Metric, Typical] | None) -> Suite:
    """No attempt may cost more than `LIMIT` times the usual tokens of its task, nor more than the
    task file allows, nor more than its share of the budget. Without that a rare loop would stay
    unseen in the numbers, and a search could spend more than it set aside."""
    if typical is None:
        return _share(ground, suite)
    usual_tokens = typical[Metric.TOKENS].values
    capped = {
        task: {
            **limit,
            "token_limit": min(limit["token_limit"], int(LIMIT * usual_tokens[task])),
        }
        for task, limit in limits_of(suite).items()
    }
    return _share(ground, with_limits(suite, capped))


def _share(ground: Ground, suite: Suite) -> Suite:
    if ground.tokens_each is None:
        return suite
    capped = {
        task: {**limit, "token_limit": min(limit["token_limit"], ground.tokens_each)}
        for task, limit in limits_of(suite).items()
    }
    return with_limits(suite, capped)


def _began(system: KernelClient, header: Mapping[str, Any]) -> None:
    """The kernel knows of a run before its first attempt, so no run can be kept back."""
    for run in arena_runs(header, [], {}, None):
        system.call("arena.record_run", {"command_id": f"{run['arena_run_id']}.begin", **run})


def _say_ends(system: KernelClient, out: Path, found: Finished) -> None:
    """Each attempt, then the end of each arm's run. The same command again says the same thing,
    and the kernel answers it the same way."""
    groups = json.loads((out / "report.json").read_text(encoding="utf-8"))["groups"]
    for name, run_id in found.run["arena_run_ids"].items():
        for item in found.attempts:
            if item.arm == name:
                told: Json = {
                    "arena_run_id": run_id,
                    "result": encode_named("ArenaAttempt", item.record),
                }
                command = f"{run_id}.{item.record.attempt}"
                system.call("arena.record_result", {"command_id": command, **told})
        end: Json = {
            "command_id": f"{run_id}.end",
            "arena_run_id": run_id,
            "finished_utc": found.finished_utc,
            "journal_sha256": found.journal_sha256,
            "report": groups[name],
        }
        system.call("arena.finish_run", end)


def usual_name(ground: Ground) -> str:
    """The folder and the name of the usual run of one model."""
    return f"usual-{name_of(ground.model_id)}"


def name_of(model_id: str) -> str:
    """A name for a folder or a lock, whatever the model is called: its digest."""
    return canonical_sha256({"model": model_id})[:16]
