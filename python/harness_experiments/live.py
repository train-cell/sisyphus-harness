"""An experiment with a model of the person in the place of the played one (plan §11.4, §11.6).

The tasks, the arms, the Arena and the statistics are the same, and so is the way of a request: each
attempt is the program with a kernel of its own, which holds the limits of the attempt before it
sends anything. What this adds is what a person has to know and to say first: which model is asked,
how much that can be at most, a budget that all attempts share, and the yes.

The budget is held between the attempts and never in the middle of one, because an attempt that the
budget has cut would say nothing about its arm. So no attempt begins that could need more than what
is left. An attempt of which nobody knows what it has used counts with the most.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import termios
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.evidence import evidence_folder
from harness_eval.arena.finished import attempts_so_far
from harness_eval.arena.journal import JOURNAL
from harness_eval.arena.record import Attempt
from harness_eval.stats import Metric
from harness_protocol.canonical import canonical_sha256

from harness_experiments.account import Kept, kept_of
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.result import EARLIER, MAIN
from harness_experiments.settings import Experiment

PROGRAM = ROOT / "evals" / "experiments" / "lib" / "look.ts"
FAILURE = re.compile(r"^live: (ERR_[A-Z_]+): (.*)$", re.MULTILINE | re.DOTALL)
USED = '{"used":'
WARM_UP, EARLIER_WORK = "warm-up.json", "earlier-work.jsonl"
MINUTE_MS: Final = 60_000
YES = frozenset({"yes", "ναι"})
# A part that somebody else does is tried twice, and so is what is left at the end (`crew.ts`).
TRIES: Final = 2
# The exit code of the program for something that it needs and that is not there (`exit.ts`).
UNAVAILABLE: Final = 6
# The kernel or the person has ended the run, and not the model.
OUTSIDE = frozenset({"budget_limit", "cost_unknown", "provider_not_allowed"})
# An arm that says one of these is not wrong: the experiment is. Its attempts prove nothing.
OURS = re.compile(r"ERR_(RECORDING|SETTINGS|ARM|KERNEL)_[A-Z]+")
# With a model of a person every other fault of the arm itself stops it too, because the rest of the
# attempts would cost something and fail the same way. These three are no fault of the arm.
OF_THE_ATTEMPT = frozenset({"ERR_PRODUCT", "ERR_MEMORY", "ERR_INTERRUPTED"})


@dataclass(frozen=True)
class Budget:
    """All attempts of the experiment together. None: nothing was said about it."""

    usd: float | None = None
    tokens: int | None = None
    minutes: float | None = None

    @property
    def is_empty(self) -> bool:
        return self.usd is None and self.tokens is None and self.minutes is None


@dataclass(frozen=True)
class Wish:
    """What the person has typed. The names are the ones of `config/models.json`."""

    model: str
    small: str | None
    budget: Budget


@dataclass(frozen=True)
class Amount:
    tokens: int = 0
    usd: float = 0.0
    calls: int = 0

    def __add__(self, other: Amount) -> Amount:
        return Amount(self.tokens + other.tokens, self.usd + other.usd, self.calls + other.calls)

    def times(self, count: int) -> Amount:
        return Amount(self.tokens * count, self.usd * count, self.calls * count)


@dataclass(frozen=True)
class Live:
    """The models as `look.ts` has found them. `most` is what one agent can use in one round of a
    task, and `folder` has what each attempt gets."""

    wish: Wish
    models: Sequence[Mapping[str, Any]]
    most: Amount
    file_sha256: str
    folder: Path

    @property
    def names(self) -> str:
        return " and ".join(str(model["name"]) for model in self.models)

    @property
    def is_local(self) -> bool:
        return all(model["is_local"] for model in self.models)

    @property
    def is_paid(self) -> bool:
        return self.most.usd > 0

    def identity(self) -> dict[str, Any]:
        """What of it can change a result. The budget is not in it, because it only says how far
        the experiment gets today."""
        most = {"tokens": self.most.tokens, "calls": self.most.calls}
        return {
            "models": list(self.models),
            "models_sha256": self.file_sha256,
            "most": most,
            "is_paid": self.is_paid,
        }


@contextmanager
def looked_at(experiment: Experiment, wish: Wish, place: Path) -> Iterator[Live]:
    """The models of the person, when they could be asked now. Nothing is sent to them."""
    if wish.budget.is_empty:
        raise ExperimentError(
            "ERR_EXPERIMENT_BUDGET",
            "a real model needs a budget, and you have named none. Say --max-cost USD for a model "
            "that costs money, or --max-tokens N and --max-minutes N for one on this computer",
        )
    folder = Path(tempfile.mkdtemp(prefix="hx-", dir=place)).resolve()
    try:
        yield _look(experiment, wish, folder)
    finally:
        remove_tree(folder)


def _look(experiment: Experiment, wish: Wish, folder: Path) -> Live:
    node = shutil.which("node")
    if node is None:
        raise ExperimentError("ERR_EXPERIMENT_TOOLS", "node is not installed")
    words = [node, str(PROGRAM), experiment.id, str(folder), "--base", str(folder)]
    words += ["--here", str(experiment.folder.parent), "--model", wish.model]
    words += [] if wish.small is None else ["--small", wish.small]
    done = subprocess.run(words, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if done.returncode != 0:
        failure = FAILURE.search(done.stderr)
        why = failure.group(2).strip() if failure else f"it ended with {done.returncode}"
        raise ExperimentError("ERR_EXPERIMENT_MODEL", f"{experiment.id}: {why[:500]}")
    said = json.loads(done.stdout.splitlines()[-1])["live"]
    most = said["most"]
    live = Live(
        wish=wish,
        models=said["models"],
        most=Amount(
            int(most["tokens"]), float(most["usd"]), int(most["answers"]) + int(most["repeats"])
        ),
        file_sha256=canonical_sha256(said["models_file"]),
        folder=folder,
    )
    if experiment.measure.primary is Metric.COST and not live.is_paid:
        raise ExperimentError(
            "ERR_EXPERIMENT_MODEL",
            f"{experiment.id} compares what the tasks cost, and {live.names} cost nothing. Write "
            "a price into config/models.json, or take models that have one",
        )
    _must_have_a_budget(live)
    return live


def _must_have_a_budget(live: Live) -> None:
    budget = live.wish.budget
    if live.is_paid and budget.usd is None:
        raise ExperimentError(
            "ERR_EXPERIMENT_BUDGET",
            f"{live.names} costs money, so the budget is in dollars: say --max-cost USD",
        )
    if not live.is_paid and (budget.tokens is None or budget.minutes is None):
        raise ExperimentError(
            "ERR_EXPERIMENT_BUDGET",
            f"{live.names} costs nothing, so the budget is in tokens and minutes: say --max-tokens "
            "N and --max-minutes N",
        )


@dataclass(frozen=True)
class Used:
    """`attempts` counts the tasks of the earlier work, too."""

    amount: Amount
    minutes: float
    attempts: int


class Purse:
    """Holds the budget. Everything is read from what the attempts have left, so it is the same
    after a stop, whatever has stopped it."""

    def __init__(self, experiment: Experiment, live: Live, out: Path, tasks: Sequence[str]) -> None:
        self.live = live
        self.out = out
        self.experiment = experiment
        self._tasks = tasks
        # Attempts of the main run that an earlier start has made.
        self._before = len(self._attempts(MAIN)[0])
        # Why no attempt may begin any more: the code and the words.
        self.why: tuple[str, str] | None = None

    @contextmanager
    def laid(self, base: Path) -> Iterator[None]:
        """What each attempt gets, at a place that is the same after a stop: it stands in the
        command of an arm, and the Arena goes on with no other command."""
        place = base / "live"
        remove_tree(place)
        shutil.copytree(self.live.folder, place)
        self.live = replace(self.live, folder=place)
        try:
            yield
        finally:
            remove_tree(place)

    def most(self, arm: str, task: str) -> Amount:
        """What one attempt can use. The kernel holds the tokens and the money for all agents of a
        task together, and each of them has its own number of answers."""
        setup = next(one.setup for one in self.experiment.arms if one.name == arm)
        workers = int(setup.get("workers") or 1)
        agents = 1 if workers == 1 else 1 + TRIES * (workers + 1)
        rounds = 2 if self.experiment.tasks[task].get("warm") is True else 1
        one = self.live.most
        return Amount(one.tokens, one.usd, one.calls * agents).times(rounds)

    @property
    def largest(self) -> Amount:
        """Nobody knows which attempt is the next one, so it may be the one that needs the most."""
        all_of_them = [
            self.most(arm.name, task) for arm in self.experiment.arms for task in self._tasks
        ]
        return max(all_of_them, key=lambda amount: amount.tokens)

    @property
    def longest_minutes(self) -> float:
        return int(self.experiment.values["limits"]["time_limit_s"]) / 60

    def _attempts(self, part: str) -> tuple[tuple[Attempt, ...], bool]:
        """What a run has made so far, and whether one of them has no end."""
        folder = self.out / part
        return attempts_so_far(folder) if (folder / JOURNAL).is_file() else ((), False)

    def used(self) -> Used:
        amount, wall_ms, attempts = Amount(), 0, 0
        for part in (EARLIER, MAIN):
            folder = self.out / part
            found, is_open = self._attempts(part)
            for item in found:
                number, task = item.record.attempt, item.record.task_id
                known = used_in(evidence_folder(folder, str(number)) / "stderr")
                amount += self.most(item.arm, task) if known is None else known
                wall_ms += item.metrics.wall_ms or item.record.wall_ms or 0
                attempts += 1
            if is_open:
                amount, attempts = amount + self.largest, attempts + 1
        for run in earlier_work(self.out).values():
            amount += self.live.most if run["used"] is None else Amount(**run["used"])
            wall_ms += int(run["ms"])
            attempts += 1
        return Used(amount, wall_ms / MINUTE_MS, attempts)

    def stops(self) -> str | None:
        """Asked before each attempt. A reason stops the experiment, and nothing is lost."""
        self.why = self._lost() or self._spent(self.used())
        return None if self.why is None else self.why[1]

    def _spent(self, used: Used) -> tuple[str, str] | None:
        budget, next_one = self.live.wish.budget, self.largest
        spent, tokens = used.amount, used.amount.tokens
        why = None
        if budget.usd is not None and spent.usd + next_one.usd > budget.usd + 1e-9:
            why = f"${spent.usd:,.4f} of ${budget.usd:,.2f} are used, and it can need "
            why += f"${next_one.usd:,.4f}"
        elif budget.tokens is not None and tokens + next_one.tokens > budget.tokens:
            why = f"{tokens:,} of {budget.tokens:,} tokens are used, and it can need "
            why += f"{next_one.tokens:,}"
        elif budget.minutes is not None and used.minutes + self.longest_minutes > budget.minutes:
            why = f"{used.minutes:,.1f} of {budget.minutes:,g} minutes are used, and it can need "
            why += f"{self.longest_minutes:,g}"
        if why is None:
            return None
        return (
            "ERR_EXPERIMENT_SPENT",
            f"the budget has no room for another attempt: {why}. The same command with a higher "
            "one goes on where this has stopped",
        )

    def _lost(self) -> tuple[str, str] | None:
        """An attempt that something else than its model has ended."""

        def why(part: str, attempts: Sequence[Attempt]) -> str | None:
            kept = (kept_of(self.out / part, item.record.attempt) for item in attempts)
            return next((said for one in kept if (said := outside(one)) is not None), None)

        earlier, main = self._attempts(EARLIER)[0], self._attempts(MAIN)[0]
        # It says what each task usually needs, and nothing can be compared without that. So more
        # attempts would cost the person something and could show nothing.
        if (said := why(EARLIER, earlier)) is not None:
            return (
                "ERR_EXPERIMENT_BROKE_OFF",
                f"{said}. That was in the earlier run, with which all others are compared, so this "
                "folder can give no result any more. Begin anew with another --out",
            )
        # The next one would fail the same way. After a new start the person has seen to it.
        if len(main) > self._before and (said := why(MAIN, main[-1:])) is not None:
            return (
                "ERR_EXPERIMENT_BROKE_OFF",
                f"{said}. The same command goes on when that is repaired",
            )
        return None


def outside(kept: Kept) -> str | None:
    """Why an attempt says nothing about its arm, or None. Its model could not be asked, a limit of
    the person ended it, or the experiment itself is broken."""
    if kept.failure is not None and kept.failure[0] not in OF_THE_ATTEMPT:
        return f"{kept.failure[0]}: {kept.failure[1]}"
    account = kept.account
    if account is None:
        return None
    reason = account.get("reason")
    if account["exit"] != UNAVAILABLE and reason not in OUTSIDE:
        return None
    said = reason or (kept.failure[1] if kept.failure is not None else "it is not available")
    return f"the model could not be asked to the end ({said})"


def used_in(stderr: Path) -> Amount | None:
    """What an arm has written down at its end: all that its kernel has counted."""
    if not stderr.is_file():
        return None
    said = stderr.read_text(encoding="utf-8", errors="replace").splitlines()
    return amount_in([line for line in said if line.startswith(USED)])


def amount_in(lines: Sequence[str]) -> Amount | None:
    if not lines:
        return None
    try:
        used = json.loads(lines[-1])["used"]
        return Amount(int(used["tokens"]), float(used["usd"]))
    except (KeyError, TypeError, ValueError):
        # intentionally ignored: nobody knows it then, and the caller counts the most
        return None


# ---------- the earlier work ----------


def tasks_before(experiment: Experiment) -> int:
    """How many tasks are done before the first attempt."""
    if experiment.values["prepare"] is None:
        return 0
    file = json.loads((experiment.folder / WARM_UP).read_text(encoding="utf-8"))
    return sum(int(pattern["times"]) for pattern in file["patterns"])


def earlier_work(out: Path) -> dict[int, dict[str, Any]]:
    """By its number what is known of each run of the earlier work. One that has begun and has no
    end has used nobody knows what."""
    place = out / EARLIER_WORK
    runs: dict[int, dict[str, Any]] = {}
    lines = place.read_text(encoding="utf-8").splitlines() if place.is_file() else []
    for at, text in enumerate(lines):
        line = json.loads(text)
        # A run that was made again stands there twice, and both have used something.
        if line["event"] == "begin":
            runs[at] = {"number": line["number"], "used": None, "ms": 0, "finished": None}
        else:
            last = max(runs)
            runs[last] |= {key: line[key] for key in ("used", "ms", "finished")}
    return runs


# ---------- before it begins ----------


def planned(purse: Purse, protocol: Mapping[str, Any]) -> Used:
    """The whole experiment, when every attempt uses the most that it can."""
    experiment = purse.experiment
    before = tasks_before(experiment)
    amount, attempts = purse.live.most.times(before), before
    for arm in experiment.arms:
        times = int(protocol["repetitions"])
        times += int(protocol["earlier_repetitions"]) if arm.role == "baseline" else 0
        for task in protocol["tasks"]:
            amount += purse.most(arm.name, task).times(times)
            attempts += times
    return Used(amount, attempts * purse.longest_minutes, attempts)


def must_agree(purse: Purse, whole: Used, tell: Callable[[str], None]) -> None:
    """Says what is about to happen, and waits for the yes of a person at a terminal."""
    live, used, name = purse.live, purse.used(), purse.experiment.id
    place = "on this computer" if live.is_local else "not on this computer"
    tell(f"{name}: this asks {live.names}, {place}. Nothing was sent yet")
    most = whole.amount
    money = f"${most.usd:,.2f}" if live.is_paid else "no money"
    tell(
        f"{name}: {whole.attempts:,} attempts. All of them together are at most {most.calls:,} "
        f"calls, {most.tokens:,} tokens, {whole.minutes:,g} minutes and {money}"
    )
    tell(f"{name}: your budget is {_said(live.wish.budget)}. It stops before it would need more")
    if used.attempts > 0:
        spent = (
            f"{used.amount.tokens:,} tokens, ${used.amount.usd:,.4f}, {used.minutes:,.1f} minutes"
        )
        tell(f"{name}: {used.attempts:,} attempts were made before, and count: {spent}")
    if not live.is_local:
        tell(f"{name}: what leaves this computer are its tasks and their files, and none of yours")
    if purse.stops() is not None and purse.why is not None:
        raise ExperimentError(purse.why[0], f"{name}: {purse.why[1]}")
    if not sys.stdin.isatty() or "CI" in os.environ:
        raise ExperimentError(
            "ERR_EXPERIMENT_YES",
            "a real model is asked only after your yes at a terminal, and nobody sits at one here. "
            "Nothing was sent",
        )
    # A word that was typed before the question is no answer to it.
    termios.tcflush(sys.stdin, termios.TCIFLUSH)
    tell("Type yes and Return to begin. Everything else ends it here")
    if sys.stdin.readline().strip().casefold() not in YES:
        raise ExperimentError("ERR_EXPERIMENT_NO", "you did not say yes, so nothing was sent")


def _said(budget: Budget) -> str:
    parts = [
        *([] if budget.usd is None else [f"${budget.usd:,.2f}"]),
        *([] if budget.tokens is None else [f"{budget.tokens:,} tokens"]),
        *([] if budget.minutes is None else [f"{budget.minutes:,g} minutes"]),
    ]
    return " and ".join(parts)
