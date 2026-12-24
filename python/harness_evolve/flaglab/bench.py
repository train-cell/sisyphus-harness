"""The runs of the lab (plan §11.3, §11.4, H11): sets of switches against each other in the arena.

First the program runs with every switch off. That shows what each task usually needs, and the
limits and the room in the budget come from there. In each comparison the set that the others are
compared with runs twice, so that the difference between two runs of the same is seen too. The
kernel knows of every comparison before its first run.

Which switches have changed something comes from the record of the program itself: the account that
an arm writes on its standard error has the `used` of its runs (D48). An arm that writes none leaves
that unknown, and then no switch is called dead.
"""

from __future__ import annotations

import json
import os
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import evidence_folder
from harness_eval.arena.finished import NOT_FINISHED, Finished, attempts_so_far, read_finished
from harness_eval.arena.guard import code_digest
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.limits import Limits, limits_of, with_limits
from harness_eval.arena.plan import Purpose, RunLabels, RunSettings
from harness_eval.arena.record import Attempt
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import RunStoppedError, run_suite
from harness_eval.arena.task import Suite, load_suite
from harness_eval.gate.evidence import rows_of
from harness_eval.gate.policy import Policy
from harness_eval.gate.run import MORE_TRIES, limits_from
from harness_eval.gate.trial import BASELINE
from harness_eval.stats import (
    AttemptRow,
    Claim,
    Comparison,
    ComparisonPlan,
    Metric,
    NoiseBand,
    Typical,
    evaluate,
    from_suites,
    typical_values,
)
from harness_eval.usage import PriceTable
from harness_memory.distill.place import keep
from harness_protocol.canonical import canonical_sha256

from harness_evolve.economics.amounts import Amount
from harness_evolve.economics.used import ROOM, Used, used_in
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.catalogue import FILE, file_of, switches_id
from harness_evolve.flaglab.search import COSTS_MORE, HARMS, HELPS, SAME, UNKNOWN, NoRoom, Seen
from harness_evolve.observe.record import Json
from harness_evolve.prove.arm import PLACE, Tried, check_laid, lay
from harness_evolve.prove.told import Told

AGAIN: Final = "baseline-again"
USUAL: Final = "usual"
ARMS: Final = "arms.json"
ATTEMPTS: Final = "attempts"
# The fewest repetitions that the statistics accept.
REPEAT: Final = 3
A_MINUTE_MS: Final = 60_000
HYPOTHESIS: Final = "another set of switches needs fewer tokens for a solved task of this model"
STOPS: Final = "after the last planned attempt, or when the budget of the search is used up"


@dataclass(frozen=True, slots=True)
class Budget:
    """The most that a whole search may use. The money is None when nobody has named a sum."""

    tokens: int
    minutes: float
    dollars: float | None = None

    def __post_init__(self) -> None:
        if (
            self.tokens < 1
            or not self.minutes > 0
            or (self.dollars is not None and self.dollars < 0)
        ):
            raise EvolveFailure("ERR_BUDGET", "a search needs some tokens and some minutes")

    @property
    def amount(self) -> Amount:
        return Amount.of(self.dollars, self.tokens, 0.0)


@dataclass(frozen=True, slots=True)
class Spent:
    used: Used
    minutes: float


@dataclass
class ArenaBench:
    """`folder` keeps every run, so the same search goes on after a stop and makes no run twice.
    `places` is where the programs work: a folder whose names say nothing."""

    told: Told
    folder: Path
    places: Path
    tried: Tried
    model_id: str
    suite_root: Path
    budget: Budget
    policy: Policy
    seed: int
    stops: Callable[[], str | None]
    prices: PriceTable | None = None
    fired: Counter[str] = field(default_factory=Counter)
    # Attempts whose arm did not say what it has used.
    silent: int = 0
    attempts: int = 0
    _typical: dict[Metric, Typical] = field(default_factory=dict)
    _limits: Limits = field(default_factory=dict)
    _solved: int = 0

    def __post_init__(self) -> None:
        self._suite: Suite = load_suite(self.suite_root)
        self._usual_run = ""
        self._why_no_room = ""

    # ---------- what each task usually needs ----------

    def measure(self) -> None:
        """Every switch off, alone. Before that nobody knows how much a comparison needs."""
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        largest = max(limit["token_limit"] for limit in limits_of(self._suite).values())
        keep(self.folder / ARMS, [{"local": not self.tried.is_paid}])
        # An attempt that nobody could count is taken for as large as it may be.
        keep(self.folder / ROOM, {"tokens_each": largest})
        run = self._run(USUAL, {BASELINE: frozenset()}, self._suite, None)
        rows = self._rows(run)
        self._solved = sum(row.outcome == "solved" for row in rows)
        if self._solved == 0:
            text = (
                "with every switch off the arm solves none of the tasks, so nothing can be compared"
            )
            raise EvolveFailure("ERR_NOTHING_SOLVED", text)
        self._typical = {
            metric: typical_values(rows, BASELINE, metric)
            for metric in (Metric.TOKENS, Metric.TIME)
        }
        self._limits = limits_from(rows, limits_of(self._suite), self.policy)
        self._usual_run = run.journal_sha256

    def room(self) -> int:
        spent, each = self.spent(), len(self._suite.tasks) * REPEAT
        if spent.used.tokens is None:
            return 0
        tokens = sum(self._typical[Metric.TOKENS].values.values()) * REPEAT
        # An attempt takes longer than its program: a home, a judge, and the end of both.
        minutes = spent.minutes / spent.used.attempts * each
        left = [
            (self.budget.tokens - spent.used.tokens) / tokens,
            (self.budget.minutes - spent.minutes) / minutes,
        ]
        if self.budget.dollars is not None and spent.used.cost_usd:
            dollars = spent.used.cost_usd / spent.used.attempts * each
            left.append((self.budget.dollars - spent.used.cost_usd) / dollars)
        return max(0, int(min(left)))

    def spent(self) -> Spent:
        """Everything so far, read from the journals."""
        wall = 0
        for place in self.folder.glob(f"*/{JOURNAL}"):
            attempts, _ = attempts_so_far(place.parent)
            wall += sum(_wall(one) for one in attempts)
        return Spent(used_in(self.folder), wall / A_MINUTE_MS)

    # ---------- one comparison ----------

    def compare(self, against: frozenset[str], sets: Sequence[frozenset[str]]) -> list[Seen]:
        arms = {BASELINE: against, AGAIN: against}
        arms |= {f"set-{number:02d}": one for number, one in enumerate(sets)}
        suite = with_limits(self._suite, self._limits)
        name = f"flags-{canonical_sha256(self._identity(arms))[:32]}"
        self._register(name, len(arms))
        rows = self._rows(self._run(name, arms, suite, name))
        plan = ComparisonPlan(
            claim=Claim.PROMOTION,
            primary=Metric.TOKENS,
            baseline=BASELINE,
            candidates=tuple(arm for arm in arms if arm not in (BASELINE, AGAIN)),
            noise=((BASELINE, AGAIN),),
            suites=from_suites([suite]),
            repetitions=REPEAT,
            typical=self._typical,
            limit=self.policy.regression.limit_factor,
            money_unknown=self.prices is None and not self.tried.is_paid,
        )
        found = evaluate(rows, plan)
        return [
            _seen(one, against, arms[one.candidate], found.noise, rows) for one in found.comparisons
        ]

    def _identity(self, arms: Mapping[str, frozenset[str]]) -> Json:
        """The same comparison has the same name, so after a stop its runs are found again."""
        return {
            "arms": {name: sorted(on) for name, on in arms.items()},
            "arm": self.tried.arm,
            "suite": self._suite.digest,
            "judge": code_digest(),
            "usual": self._usual_run,
            "seed": self.seed,
        }

    def _register(self, name: str, arms: int) -> None:
        self.told.registered(
            self.folder / f"{name}.json",
            {
                "experiment_id": name,
                "hypothesis": HYPOTHESIS,
                "primary_outcome": str(Metric.TOKENS),
                "margin": Claim.PROMOTION.margin,
                "max_attempts": len(self._suite.tasks) * REPEAT * arms,
                "stopping_rule": STOPS,
                "scorer_sha256": code_digest(),
            },
        )

    # ---------- the arena ----------

    def _run(
        self,
        name: str,
        arms: Mapping[str, frozenset[str]],
        suite: Suite,
        experiment_id: str | None,
    ) -> Finished:
        out = self.folder / name
        out.mkdir(mode=0o700, exist_ok=True)
        self.places.mkdir(mode=0o700, exist_ok=True)
        self.places.chmod(0o700)
        laid = {arm: self._laid(on) for arm, on in arms.items()}
        (self.places / ATTEMPTS).mkdir(mode=0o700, exist_ok=True)
        # Who knows a name can go through. Nobody can ask which names there are.
        self.places.chmod(0o100)
        entries = [self._entry(arm, place) for arm, (place, _) in laid.items()]
        keep(out / ARMS, entries)
        try:
            self._go(out, load_arms(out / ARMS), suite, experiment_id)
        except RunStoppedError:
            if self._why_no_room:
                raise NoRoom(self._why_no_room) from None
            raise
        for place, files in laid.values():
            check_laid(place, files)
        tasks = [task.spec.id for task in suite.tasks]
        self._listen(out, arms, run := read_finished(out, tasks))
        if experiment_id is not None:
            self.told.ended(out, tasks)
        return run

    def _go(self, out: Path, arms: list[Arm], suite: Suite, experiment_id: str | None) -> None:
        """What we or the computer have failed is done again, as in the gate."""
        purpose: Purpose = "baseline" if experiment_id is None else "candidate"
        for _ in range(MORE_TRIES + 1):
            summary = run_suite(
                suite,
                arms,
                out=out,
                settings=RunSettings(self.seed, REPEAT),
                labels=RunLabels(suite.root.name, purpose, experiment_id),
                prices=self.prices,
                allow_live=frozenset(arm.name for arm in arms)
                if self.tried.is_live
                else frozenset(),
                tmp_base=self.places / ATTEMPTS,
                host_env=dict(os.environ),
                began=None if experiment_id is None else self.told.began,
                stops=self._stops,
            )
            if summary.valid:
                return
            regrade(suite, out, dict(os.environ))
        raise ArenaError(NOT_FINISHED, "the runs are not complete; the same command goes on")

    def _stops(self) -> str | None:
        """Asked before each attempt. Whatever the plan has said, nobody spends more than this."""
        spent = self.spent()
        most = max((limit["token_limit"] for limit in self._limits.values()), default=0)
        used = spent.used
        if used.tokens is None:
            self._why_no_room = "nobody knows how much was used"
        elif used.tokens + most > self.budget.tokens:
            self._why_no_room = "the tokens of the search are used up"
        elif spent.minutes >= self.budget.minutes:
            self._why_no_room = "the time of the search is used up"
        elif self.budget.dollars is not None and (used.cost_usd or 0.0) >= self.budget.dollars > 0:
            self._why_no_room = "the money of the search is used up"
        return self._why_no_room or self.stops()

    def _entry(self, arm: str, place: Path) -> Json:
        command = [str(word).replace(PLACE, str(place)) for word in self.tried.arm["command"]]
        label = f"{self.tried.arm['version']}+{place.name[:12]}"
        return {**self.tried.arm, "name": arm, "version": label, "command": command}

    def _laid(self, on: frozenset[str]) -> tuple[Path, dict[str, bytes]]:
        """The folder with the part that switches these on, and what stands in it."""
        files = {f"{switches_id(self.model_id)}/{FILE}": file_of(self.model_id, on)}
        named = canonical_sha256({"place": self.places.name, "on": sorted(on)})
        place = self.places / named[:32]
        lay(place, files)
        return place, files

    def _rows(self, run: Finished) -> list[AttemptRow]:
        [facts] = from_suites([self._suite])
        return list(rows_of(run, facts))

    # ---------- what has changed something ----------

    def _listen(self, out: Path, arms: Mapping[str, frozenset[str]], run: Finished) -> None:
        for item in run.attempts:
            self.attempts += 1
            used = _account_in(evidence_folder(out, str(item.record.attempt)) / "stderr")
            if used is None:
                self.silent += 1
                continue
            if used["model_id"] != self.model_id:
                text = f"the arm works with {used['model_id']} and not with {self.model_id}"
                raise EvolveFailure("ERR_ARM", text)
            names = {flag["flag_id"] for flag in used["flags"] if flag["times"] > 0}
            self.fired.update(names & arms[item.arm])


def _wall(one: Attempt) -> int:
    return one.metrics.wall_ms or one.record.wall_ms or 0


def _account_in(place: Path) -> Json | None:
    """What the program has said at the end of its run about what it used. The last one counts."""
    try:
        lines = place.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        # intentionally ignored: the caller counts it as an attempt that said nothing
        return None
    for line in reversed(lines):
        if not line.startswith('{"account"'):
            continue
        try:
            used: Any = json.loads(line)["account"]["used"]
            if isinstance(used["model_id"], str) and all(
                isinstance(one["flag_id"], str) and isinstance(one["times"], int)
                for one in used["flags"]
            ):
                return dict(used)
        except (KeyError, TypeError, ValueError):
            # intentionally ignored: an account without it is counted like no account
            return None
    return None


def _seen(
    one: Comparison,
    against: frozenset[str],
    on: frozenset[str],
    noise: NoiseBand,
    rows: Sequence[AttemptRow],
) -> Seen:
    mine = [row for row in rows if row.arm == one.candidate]
    ratio = one.ratios[Metric.TOKENS].per_solved
    numbers = {} if ratio is None else {
        "tokens": ratio.estimate, "lower": ratio.lower, "upper": ratio.upper
    }  # fmt: skip
    solved = sum(row.outcome == "solved" for row in mine)
    return Seen(on, against, word_of(one, noise), solved, len(mine), **numbers)


def word_of(one: Comparison, noise: NoiseBand) -> str:
    """A difference counts when it is larger than the one between two runs of the same (plan §4
    rule 5). Fewer tokens count only when no solved task was lost for them."""
    success, ratio = one.success, one.ratios[Metric.TOKENS].per_solved
    if success is None or noise.success is None:
        return UNKNOWN
    if one.protected_lost or success.estimate < -noise.success:
        return HARMS
    solves_more = success.estimate > noise.success
    band = noise.ratios.get(Metric.TOKENS)
    if ratio is None or band is None or ratio.lower is None or ratio.upper is None:
        return COSTS_MORE if solves_more else UNKNOWN
    if ratio.estimate * band < 1 and ratio.upper < 1:
        return HELPS
    if solves_more:
        return COSTS_MORE
    return HARMS if ratio.estimate > band and ratio.lower > 1 else SAME
