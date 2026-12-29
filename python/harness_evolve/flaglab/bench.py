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
import math
import os
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from typing import Any, Final

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import evidence_folder
from harness_eval.arena.finished import NOT_FINISHED, Finished, attempts_so_far, read_finished
from harness_eval.arena.guard import code_digest
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.limits import Limits, limits_of, with_limits
from harness_eval.arena.plan import ID, Purpose, RunLabels, RunSettings
from harness_eval.arena.record import Attempt
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import RunStoppedError, run_suite
from harness_eval.arena.task import Suite, load_suite
from harness_eval.gate.evidence import rows_of, tokens_of
from harness_eval.gate.policy import Policy
from harness_eval.gate.run import MORE_TRIES, limits_from
from harness_eval.gate.trial import BASELINE
from harness_eval.stats import AttemptRow, Metric, from_suites, typical_values
from harness_eval.stats.bounds import MIN_FAMILIES
from harness_eval.usage import PriceTable
from harness_memory.distill.place import keep
from harness_protocol.canonical import canonical_sha256

from harness_evolve.economics.amounts import Amount
from harness_evolve.economics.used import ROOM, Used, used_in
from harness_evolve.errors import EvolveFailure
from harness_evolve.flaglab.catalogue import file_of
from harness_evolve.flaglab.compared import LEAST_GAIN, compared
from harness_evolve.flaglab.search import NoRoom, Seen
from harness_evolve.observe.record import Json
from harness_evolve.propose.standing import FILE, switches_id
from harness_evolve.prove.arm import PLACE, Tried, check_laid, lay
from harness_evolve.prove.told import Told, read_json

AGAIN: Final = "baseline-again"
USUAL: Final = "usual"
ARMS: Final = "arms.json"
ATTEMPTS: Final = "attempts"
# How much room there was each time that the search has asked.
PLANNED: Final = "planned.json"
# The fewest repetitions that the statistics accept.
REPEAT: Final = 3
A_MINUTE_MS: Final = 60_000
# So many letters of what a program has said when it crashed.
LAST_WORDS: Final = 300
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
    # The money, never too little: an attempt whose price nobody knows is taken for the dearest
    # tokens, and as many of them as it may use. None when the price of no attempt is known.
    dollars: float | None = None
    # The dearest attempt so far.
    dearest: float = 0.0


def suite_of(root: Path) -> Suite:
    suite = load_suite(root)
    families = {task.spec.family for task in suite.tasks}
    if len(families) < MIN_FAMILIES:
        text = f"{MIN_FAMILIES} families of tasks are the fewest, and these are {len(families)}"
        raise EvolveFailure("ERR_SUITE_SMALL", text)
    return suite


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
    # Hears before each attempt how many of them have ended.
    progress: Callable[[int], None] | None = None
    fired: Counter[str] = field(default_factory=Counter)
    # Attempts whose arm did not say what it has used.
    silent: int = 0
    attempts: int = 0
    # What each task needs with every switch off.
    _usual: Mapping[str, float] = field(default_factory=dict)
    _limits: Limits = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._suite: Suite = suite_of(self.suite_root)
        self._largest = max(limit["token_limit"] for limit in limits_of(self._suite).values())
        self._usual_run = ""
        self._asked = 0
        self._why_no_room = ""
        self._refused: EvolveFailure | None = None
        self._compared = 0

    # ---------- what each task usually needs ----------

    def measure(self) -> None:
        """Every switch off, alone. Before that nobody knows how much a comparison needs."""
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        keep(self.folder / ARMS, [{"local": not self.tried.is_paid}])
        # An attempt that nobody could count is taken for as large as it may be.
        keep(self.folder / ROOM, {"tokens_each": self._largest})
        try:
            run = self._run(USUAL, {BASELINE: frozenset()}, self._suite, None)
            rows = self._rows(run)
            counted = [row for row in rows if row.tokens is not None]
            known = {row.task for row in counted}
            solves = any(row.outcome == "solved" for row in rows)
            if not solves or known != {row.task for row in rows}:
                raise self._useless(
                    [one for one in run.attempts if one.record.task_id not in known]
                )
            for task in sorted(known):
                if not median(row.tokens or 0 for row in counted if row.task == task):
                    text = f"the arm says that {task} needs no tokens. Is `usage_dialect` right?"
                    raise EvolveFailure("ERR_ARM", text)
        except EvolveFailure:
            # The arm does not work. When somebody has repaired it, the same search begins again
            # with these runs. The ones of before stay, because they have cost something.
            number = len(list(self.folder.glob(f"{USUAL}-*")))
            (self.folder / USUAL).rename(self.folder / f"{USUAL}-{number}")
            raise
        self._usual = typical_values(counted, BASELINE, Metric.TOKENS).values
        self._limits = limits_from(counted, limits_of(self._suite), self.policy)
        self._usual_run = run.journal_sha256

    def _useless(self, silent: Sequence[Attempt]) -> EvolveFailure:
        """Why nothing can be compared with this arm. `silent` are attempts that nobody could count,
        and the words of one that has crashed say the most."""
        for item in silent:
            place = evidence_folder(self.folder / USUAL, str(item.record.attempt)) / "stderr"
            said = place.read_text(encoding="utf-8", errors="replace") if place.is_file() else ""
            if item.record.outcome == "crashed" and said.strip():
                words = said.strip().splitlines()[-1][:LAST_WORDS]
                return EvolveFailure(
                    "ERR_ARM", f"the arm has crashed. Its last words were: {words}"
                )
        if silent:
            name = silent[0].record.task_id
            text = f"nobody could count the tokens of {name}. Is `usage_dialect` right?"
            return EvolveFailure("ERR_ARM", text)
        text = "with every switch off the arm solves none of the tasks, so nothing can be compared"
        return EvolveFailure("ERR_NOTHING_SOLVED", text)

    def room(self) -> int:
        """After a stop the answers of before stay. The runs that were made meanwhile have used some
        of the budget, and with less room the search would ask for other sets and begin anew."""
        place, said = self.folder / PLANNED, []
        if place.is_file() and (told := read_json(place))["usual"] == self._usual_run:
            said = told["rooms"]
        if self._asked == len(said):
            said = [*said, self._left()]
            keep(place, {"usual": self._usual_run, "rooms": said})
        self._asked += 1
        return int(said[self._asked - 1])

    def _left(self) -> int:
        spent, each = self.spent(), len(self._suite.tasks) * REPEAT
        if spent.used.tokens is None:
            return 0
        tokens = sum(self._usual.values()) * REPEAT
        # An attempt takes longer than its program: a home, a judge, and the end of both.
        minutes = spent.minutes / spent.used.attempts * each
        left = [
            (self.budget.tokens - spent.used.tokens) / tokens,
            (self.budget.minutes - spent.minutes) / minutes,
        ]
        if self.budget.dollars is not None and self.tried.is_paid and spent.dollars != 0:
            if spent.dollars is None:
                return 0
            dollars = spent.dollars / spent.used.attempts * each
            left.append((self.budget.dollars - spent.dollars) / dollars)
        return max(0, int(min(left)))

    def spent(self) -> Spent:
        """Everything so far, read from the journals."""
        places = [place.parent for place in self.folder.glob(f"*/{JOURNAL}")]
        attempts = [one for place in places for one in attempts_so_far(place)[0]]
        used, minutes = used_in(self.folder), sum(map(_wall, attempts)) / A_MINUTE_MS
        known = [
            (cost, tokens_of(one) or self._largest)
            for one in attempts
            if (cost := one.record.usage.cost_usd) is not None
        ]
        if not known:
            return Spent(used, minutes)
        dearest = max(cost for cost, _ in known)
        unknown = max(dearest, max(cost / tokens for cost, tokens in known) * self._largest)
        dollars = math.fsum(cost for cost, _ in known) + (used.attempts - len(known)) * unknown
        return Spent(used, minutes, dollars, dearest)

    # ---------- one comparison ----------

    def compare(self, against: frozenset[str], sets: Sequence[frozenset[str]]) -> list[Seen]:
        arms = {BASELINE: against, AGAIN: against}
        arms |= {f"set-{number:02d}": one for number, one in enumerate(sets)}
        suite = with_limits(self._suite, self._limits)
        self._compared += 1
        name = f"flags-{canonical_sha256(self._identity(arms))[:32]}"
        self._register(name, len(arms))
        rows = self._rows(self._run(name, arms, suite, name))
        others = {arm: on for arm, on in arms.items() if arm not in (BASELINE, AGAIN)}
        limit = self.policy.regression.limit_factor
        return compared(rows, against, others, self._usual, limit, self.seed)

    def _identity(self, arms: Mapping[str, frozenset[str]]) -> Json:
        """After a stop the search asks the same in the same order, so its runs are found again by
        their name. The number is in it, because the set that has won is seen once more against what
        is in use, and that needs runs that have not chosen it."""
        return {
            "number": self._compared,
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
                "margin": LEAST_GAIN,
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
            if self._refused is not None:
                raise self._refused from None
            silent = self._silent() if name == USUAL else ()
            if len(silent) >= REPEAT or (silent and self._why_no_room):
                raise self._useless(silent) from None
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
                labels=RunLabels(_label_of(suite), purpose, experiment_id),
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

    def _silent(self) -> Sequence[Attempt]:
        """The first attempts, when nobody could count any of them. Each one is charged as the
        largest, and more of them would show nothing else."""
        so_far = self._first()
        return () if any(tokens_of(one) is not None for one in so_far) else so_far

    def _first(self) -> Sequence[Attempt]:
        """The attempts with every switch off. Those of an arm that somebody had to repair lie in
        another folder."""
        out = self.folder / USUAL
        return attempts_so_far(out)[0] if (out / JOURNAL).is_file() else ()

    def _stops(self) -> str | None:
        """Asked before each attempt. Whatever the plan has said, nobody spends more than this."""
        if not self._usual and len(self._silent()) >= REPEAT:
            return "the arm does not work"
        spent, limits = self.spent(), self._limits or limits_of(self._suite)
        most = max(limit["token_limit"] for limit in limits.values())
        used = spent.used
        if self.progress is not None:
            self.progress(used.attempts)
        if used.tokens is None:
            self._why_no_room = "nobody knows how much was used"
        elif used.tokens + most > self.budget.tokens:
            self._why_no_room = "the next attempt may need more tokens than are left"
        elif spent.minutes >= self.budget.minutes:
            self._why_no_room = "the time of the search is used up"
        elif self.budget.dollars is not None and self.tried.is_paid:
            if spent.dollars is None and len(self._first()) >= REPEAT:
                text = (
                    "nobody knows what an attempt costs. Does the file of --prices have this "
                    "model, also with the price of what is written into the cache?"
                )
                self._refused = EvolveFailure("ERR_PRICE", text)
                return text
            if (spent.dollars or 0.0) + spent.dearest > self.budget.dollars:
                self._why_no_room = "the next attempt may need more money than is left"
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

    def is_idle(self, flag: str) -> bool:
        return self.attempts > 0 and not self.silent and flag not in self.fired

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


def _label_of(suite: Suite) -> str:
    """A person gives the folder of the tasks any name, and the record takes only a plain one."""
    name = suite.root.name
    return name if ID.fullmatch(name) else "tasks"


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
