"""The flag lab: the search for one model, from all flags off (plan §10.2, §10.6, card M4.5).

The steps, one batch of comparisons each:
  0  what is usual: the arm of all off, alone, for the limits of the batches
  1  each searched flag alone against all off
  2  every pair of the flags that ran without hurting, against all off
  3  the flags of the best set taken away one at a time: a flag stays only when its removal
     is proven worse than what is left (`search.eliminate`)
  4  the set that is kept, against the state the product has stored for the model, once more

A batch is one run of the arena. A stop comes between batches, or when the arena stops a run; the
batches that ended are read again and never run twice. A stop that is not the end (the owner has
switched the engine off, the arena stopped a run) keeps the money set aside. An end (the search is
done, its runs or its time are used up) settles the money and ends the runs. The verdicts are the
statistics' own.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Final

from harness_eval.arena.runner import RunStoppedError
from harness_eval.arena.task import load_suite
from harness_eval.gate.trial import BASELINE
from harness_eval.stats import Evaluation, Metric, Typical
from harness_protocol.client import KernelClient

from harness_evolve.clock import Clock
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab import search
from harness_evolve.flaglab.arm import FLAGS_SLOT
from harness_evolve.flaglab.budget import Budget, has_ended, is_over, reserve, trial_folder
from harness_evolve.flaglab.catalogue import Catalogue
from harness_evolve.flaglab.catalogue import read as read_catalogue
from harness_evolve.flaglab.compare import (
    AGAIN,
    REPEAT,
    Ground,
    batch_key,
    compare,
    name_of,
    usual,
    usual_name,
)
from harness_evolve.flaglab.fires import fired_in
from harness_evolve.observe.record import Json
from harness_evolve.propose.runs import close, run_of, works_of
from harness_evolve.propose.used import used_in
from harness_evolve.switches import PROPOSE, is_on

ARM_ERROR: Final = "ERR_ARM"
ORDER_ERROR: Final = "ERR_ORDER"
ENDED: Final = "ERR_SEARCH_ENDED"
# The set of the comparison that is kept, against the state that is stored.
KEPT: Final = "set-kept"
# The set without the flag that is judged in a removal.
WITHOUT: Final = "without"
DONE: Final = "the search is done"


class Stop(Exception):
    """The search stops here. `final` is true when nothing more can run: the search is then ended
    and
    its money settled. Otherwise it is paused, and its money stays set aside for the next call."""

    def __init__(self, why: str, *, final: bool) -> None:
        super().__init__(why)
        self.why = why
        self.final = final


@dataclass
class Known:
    """What the search has learned. A phase that did not end is not in it."""

    typical: Mapping[Metric, Typical] | None = None
    alone: dict[str, search.Result] = field(default_factory=dict)
    alone_counts: dict[str, int] = field(default_factory=dict)
    pairs: dict[str, search.Result] = field(default_factory=dict)
    best: search.Result | None = None
    kept: frozenset[str] | None = None
    candidate: frozenset[str] | None = None
    said: list[Json] = field(default_factory=list)


def check_arm(arm: Json) -> Json:
    """The arm of one model: a model name, a command with `{flags}` once in it, the usage dialect, a
    version, and whether the model is local. Anything else is refused before a run."""
    command = arm.get("command")
    if not isinstance(arm.get("model_id"), str) or not arm["model_id"]:
        raise EvolveFailure(ARM_ERROR, "the arm names its model")
    if not isinstance(command, list) or not command or not all(isinstance(w, str) for w in command):
        raise EvolveFailure(ARM_ERROR, "the command of the arm is a list of words")
    if sum(word.count(FLAGS_SLOT) for word in command) != 1:
        raise EvolveFailure(ARM_ERROR, f"the command of the arm has {FLAGS_SLOT} exactly once")
    if not isinstance(arm.get("usage_dialect"), str) or not isinstance(arm.get("version"), str):
        raise EvolveFailure(ARM_ERROR, "the arm has a usage dialect and a version")
    if not isinstance(arm.get("local"), bool):
        raise EvolveFailure(ARM_ERROR, "the arm says whether its model is local")
    return arm


class Lab:
    """One search per model. Its batches are kept in the trial folder of the search, and the kernel
    holds the runs that hold its money."""

    def __init__(
        self,
        system: KernelClient,
        app_home: Path,
        clock: Clock,
        budget: Budget,
        *,
        seed: int,
        suite_root: Path,
        allow_live: bool = False,
    ) -> None:
        self._system = system
        self._home = app_home
        self._clock = clock
        self._budget = budget
        self._seed = seed
        self._suite_root = suite_root
        self._allow_live = allow_live
        self._asks = ""

    def search(self, arm: Json) -> Json:
        """The whole search for one model, as far as its budget goes, and the report of it."""
        arm = check_arm(arm)
        model = str(arm["model_id"])
        if not is_on(self._system, PROPOSE):
            raise EvolveFailure("ERR_EVOLVE_OFF", f"{PROPOSE} is off, so no flag is searched")
        with _locked(self._system, f"flag-lab-{name_of(model)}"):
            return self._search(arm, model)

    def _search(self, arm: Json, model: str) -> Json:
        suite = load_suite(self._suite_root)
        catalogue = read_catalogue(self._system, model)
        asks = _run_id(model, self._seed, self._budget, suite.digest)
        self._asks = asks
        if has_ended(run_of(self._system, asks)):
            raise EvolveFailure(ENDED, "this search has ended and its money is settled")
        trial = trial_folder(self._home, asks)
        reserve(
            self._system,
            self._clock,
            self._budget,
            asks=asks,
            home=self._home,
            provider=str(arm.get("provider_id", "local")),
            model_id=model,
            local=bool(arm["local"]),
            folder=trial,
        )
        ground = Ground(
            system=self._system,
            folder=trial,
            clock=self._clock,
            model_id=model,
            arm=arm,
            suite=suite,
            seed=self._seed,
            repeat=REPEAT,
            allow_live=self._allow_live,
            tokens_each=None,
            stops=self._paused_reason,
        )
        known = Known()
        try:
            self._phases(ground, catalogue, known)
            why, final = DONE, True
        except Stop as stop:
            why, final = stop.why, stop.final
        except RunStoppedError as stop:
            why, final = f"the arena stopped a run: {stop}", False
        if final:
            close(self._system, self._home, asks, why)
        return _report(catalogue, known, why, final, self._budget, trial, asks)

    def _phases(self, ground: Ground, catalogue: Catalogue, known: Known) -> None:
        if not catalogue.searched:
            known.kept = frozenset()
            return
        share = self._share(ground, 1)
        known.typical = usual(replace(ground, tokens_each=share))
        order = search.seeded(catalogue.searched, self._seed)
        singles = {f"set-{rank:02d}": frozenset({flag}) for rank, flag in enumerate(order)}
        ev, counts = self._batch(
            ground, known, {BASELINE: frozenset(), AGAIN: frozenset(), **singles}
        )
        known.alone_counts = counts
        known.alone = {next(iter(on)): _found(ev, name, on, counts) for name, on in singles.items()}
        pool = search.pool_after_alone(known.alone.values(), self._seed)
        if len(pool) >= search.GROUP:
            pairs = {f"pair-{rank:02d}": group for rank, group in enumerate(search.together(pool))}
            ev, counts = self._batch(
                ground, known, {BASELINE: frozenset(), AGAIN: frozenset(), **pairs}
            )
            known.pairs = {name: _found(ev, name, group, counts) for name, group in pairs.items()}
        best = search.best_of([*known.alone.values(), *known.pairs.values()], self._seed)
        known.best = best
        if best is None:
            known.kept = frozenset()
        else:
            known.kept = search.eliminate(best.flags, self._seed, self._judge(ground, known))
        reference = catalogue.stored_on
        if known.kept != reference:
            sets = {BASELINE: reference, AGAIN: reference, KEPT: known.kept}
            ev, _counts = self._batch(ground, known, sets)
            if ev.of(KEPT).verdict == "better":
                known.candidate = known.kept

    def _judge(
        self, ground: Ground, known: Known
    ) -> Callable[[frozenset[str], frozenset[str]], str]:
        """A removal is one batch: the set that is left against the set without the flag."""

        def judge(current: frozenset[str], without: frozenset[str]) -> str:
            sets = {BASELINE: current, AGAIN: current, WITHOUT: without}
            ev, _counts = self._batch(ground, known, sets)
            return ev.of(WITHOUT).verdict

        return judge

    def _share(self, ground: Ground, arms: int) -> int:
        """What one attempt of a batch of `arms` sets may use: the budget shared equally by the
        runs,
        and then by the attempts of the batch, so that the batches together cannot spend more."""
        attempts = arms * len(ground.suite.tasks) * REPEAT
        share = self._budget.per_run_tokens() // attempts
        if share < 1:
            raise EvolveFailure(
                "ERR_NO_MONEY", f"{attempts} attempts share too few tokens to run the search"
            )
        return share

    def _batch(
        self, ground: Ground, known: Known, sets: Mapping[str, frozenset[str]]
    ) -> tuple[Evaluation, dict[str, int]]:
        """One comparison of the sets, all against the first set. Its fires are read from its own
        folder, so they are the same after a stop as before it."""
        if known.typical is None:
            raise EvolveFailure(ORDER_ERROR, "the usual run comes before every comparison")
        key = batch_key(ground, sets, usual_name(ground))
        self._before_batch(ground, ground.folder / key)
        candidates = [name for name in sets if name not in (BASELINE, AGAIN)]
        ev = compare(
            replace(ground, tokens_each=self._share(ground, len(sets))),
            sets,
            candidates,
            known.typical,
            usual_name(ground),
        )
        counts = fired_in(ground.folder / key)
        for name in candidates:
            known.said.append({"flags": sorted(sets[name]), **_said(ev, name)})
        return ev, counts

    def _before_batch(self, ground: Ground, folder: Path) -> None:
        """Asked before each batch: a batch that has no folder yet needs a run of the budget."""
        if not folder.exists() and _runs_started(ground.folder) >= self._budget.runs:
            raise Stop("the budget of runs is used up", final=True)
        run = run_of(self._system, works_of(self._asks))
        if is_over(self._clock, run):
            raise Stop("the time of the search is over", final=True)
        why = self._paused_reason()
        if why is not None:
            raise Stop(why, final=False)

    def _paused_reason(self) -> str | None:
        """Asked before each attempt: why nobody goes on with this search now."""
        if not self._system.call("guards.killswitch_status")["evolution_enabled"]:
            return "the owner has switched changes off"
        if not is_on(self._system, PROPOSE):
            return f"{PROPOSE} is off"
        return None


def _found(
    ev: Evaluation, name: str, on: frozenset[str], counts: Mapping[str, int]
) -> search.Result:
    """What one set says, with the flags of it whose code ran in the trials of its batch."""
    found = ev.of(name)
    ran = frozenset(flag for flag in on if counts.get(flag, 0) > 0)
    score = 0.0 if found.success is None else found.success.estimate
    return search.Result(on, found.verdict, ran, score)


def _said(ev: Evaluation, name: str) -> Json:
    found = ev.of(name)
    return {
        "verdict": found.verdict,
        "pairs": found.pairs,
        "tasks": found.tasks,
        "families": found.families,
        "p_corrected": found.p_corrected,
    }


def _runs_started(folder: Path) -> int:
    """Each batch and the usual run is one run of the budget, and each has a folder."""
    if not folder.is_dir():
        return 0
    return sum(1 for child in folder.iterdir() if child.is_dir())


def _report(
    catalogue: Catalogue,
    known: Known,
    why: str,
    final: bool,
    budget: Budget,
    trial: Path,
    asks: str,
) -> Json:
    used = used_in(trial) if trial.is_dir() else None
    return {
        "model_id": catalogue.model_id,
        "status": "done" if why == DONE else "stopped",
        "why": why,
        "settled": final,
        "searched": list(catalogue.searched),
        "stored_on": sorted(catalogue.stored_on),
        "kept_out": dict(catalogue.kept_out),
        "not_switches": list(catalogue.not_switches),
        "unknown": list(catalogue.unknown),
        "flags": {
            flag: {
                "alone": known.alone[flag].verdict if flag in known.alone else None,
                "fired_outputs": known.alone_counts.get(flag, 0),
            }
            for flag in catalogue.searched
        },
        "dead": sorted(flag for flag in known.alone if known.alone_counts.get(flag, 0) == 0),
        "best": None if known.best is None else sorted(known.best.flags),
        "kept": None if known.kept is None else sorted(known.kept),
        "candidate": None if known.candidate is None else sorted(known.candidate),
        "comparisons": known.said,
        "budget": {"runs": budget.runs, "tokens": budget.tokens, "minutes": budget.minutes},
        "used": None if used is None else {"tokens": used.tokens, "usd": used.cost_usd},
        "asks": asks,
    }


@contextmanager
def _locked(system: KernelClient, name: str) -> Iterator[None]:
    """One search per model at a time: the same lock that a trial takes on its part."""
    wish: Json = {"locks": [{"kind": "artifact", "name": name}], "owner": "evolve"}
    system.call("guards.acquire_lock", wish)
    try:
        yield
    finally:
        system.call("guards.release_lock", wish)


def _run_id(model: str, seed: int, budget: Budget, suite_sha: str) -> str:
    """The name of the search: the model, the seed, the budget and the suite. Another budget is
    another search, with money of its own."""
    text = json.dumps(
        [model, seed, budget.runs, budget.tokens, budget.minutes, suite_sha], sort_keys=True
    )
    return "flags-" + hashlib.sha256(text.encode()).hexdigest()[:24]
