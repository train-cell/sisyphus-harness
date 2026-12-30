"""Runs one experiment (plan §11.4, §11.6), always in the same order:

1. everything is registered: the settings, the tasks, the played answers, the programs;
2. the earlier work is done, if the attempts begin with a home that has some;
3. an earlier run of the baseline alone gives the usual tokens, money and time of each task;
4. the main run has the baseline twice and every candidate, in mixed order;
5. the statistics of the Arena judge, and the result is written down.

The Arena runs and grades. An attempt gets the words of the task and a copy of its files, and
neither its arm nor its model knows the right answer. A run that was stopped goes on with the same
command and the same folder. The model is played, or it is one of the person: then `live.py` holds
the budget and asks for the yes, and nothing else differs.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path
from typing import Any

from harness_eval.arena.adapters import load_arms
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.journal import write_atomically
from harness_eval.arena.plan import Purpose, RunLabels, RunSettings
from harness_eval.arena.record import hardware
from harness_eval.arena.runner import RUNS, RunStoppedError, run_suite
from harness_eval.arena.task import TASKS_FOLDER, Suite, load_suite
from harness_eval.report.recorded import RecordedAttempt, RecordedRun
from harness_eval.report.runs import read_run
from harness_eval.stats import from_suites
from harness_eval.stats.rows import CRASHED
from harness_protocol.reader import parse_strict

from harness_experiments import registration, result
from harness_experiments.account import Kept, calls_of, kept_of, money_of, tokens_of
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, alone, registry, short_base
from harness_experiments.live import (
    OURS,
    Live,
    Purse,
    Wish,
    looked_at,
    must_agree,
    outside,
    planned,
)
from harness_experiments.measures import specials_of
from harness_experiments.preparation import prepare
from harness_experiments.result import EARLIER, MAIN, AttemptNumbers, Result, RunFacts
from harness_experiments.settings import PLAYED_FOLDER, Experiment, limited

HERE = ROOT / "evals" / "experiments"
OUTPUT_LIMIT = 4 << 20


@dataclass(frozen=True)
class Bench:
    """Where an experiment works. `tell` gets what is going on, for a person who waits. `wish` names
    a model of the person, and without it the models are played."""

    out: Path
    tell: Callable[[str], None]
    quick: bool = False
    wish: Wish | None = None

    @property
    def token(self) -> str:
        """The same for the same folder, so that a stopped run finds its places again."""
        return hashlib.sha256(str(self.out.resolve()).encode()).hexdigest()[:8]


def run_experiment(experiment: Experiment, bench: Bench) -> Result:
    check_recordings(experiment)
    base = short_base(bench.token)
    if bench.wish is None:
        with alone(bench.out, base):
            return _run(experiment, bench, base, None)
    with looked_at(experiment, bench.wish, base.parent) as live:
        size = _size(experiment, bench)
        purse = Purse(experiment, live, bench.out, size["tasks"])
        must_agree(purse, planned(purse, size), bench.tell)
        with alone(bench.out, base), purse.laid(base):
            return _run(experiment, bench, base, purse)


def _size(experiment: Experiment, bench: Bench) -> dict[str, Any]:
    """How much this run does of what the settings say."""
    quick = [str(experiment.values["quick_task"])]
    return {
        "is_quick": bench.quick,
        # A stored document has its names in the order of the alphabet, and a reader needs this one.
        "arms": [arm.name for arm in experiment.arms],
        "tasks": quick if bench.quick else [task.spec.id for task in experiment.suite.tasks],
        "earlier_repetitions": 1 if bench.quick else int(experiment.values["earlier_repetitions"]),
        "repetitions": 1 if bench.quick else experiment.repetitions,
        "order_seed": int(experiment.values["order_seed"]),
    }


def _run(experiment: Experiment, bench: Bench, base: Path, purse: Purse | None) -> Result:
    """`purse` is there when models of the person are asked."""
    out, name = bench.out, experiment.id
    suite = _quick_suite(experiment, out) if bench.quick else experiment.suite
    protocol = {**_size(experiment, bench), "suite_sha256": suite.digest}
    if purse is not None:
        protocol["live"] = purse.live.identity()
    digest = registration.register(experiment, protocol, out, base)
    bench.tell(f"{name}: registered as {digest[:12]}, before the first attempt")
    prepared = prepare(experiment, out, base, _models(experiment), bench.tell, purse)
    home = None if prepared is None else prepared.home
    runner = _Runner(experiment, bench, suite, protocol, digest, base, home, purse)
    earlier = runner.run(EARLIER, [experiment.baseline], "baseline")
    main = runner.run(MAIN, [arm.name for arm in experiment.arms], "candidate")
    _record(experiment, out, base)
    found = registration.confirm(experiment, protocol, out)
    done = Result(
        settings=experiment.values,
        protocol=protocol,
        registered_utc=found.registered_utc,
        registration_sha256=digest,
        facts=from_suites([suite])[0].tasks,
        runs=(earlier[0], main[0]),
        attempts=(*earlier[1], *main[1]),
        computer=hardware(),
        preparation=None if prepared is None else prepared.account,
    )
    result.save(done, out / result.RESULT_FILE)
    return done


def check_recordings(experiment: Experiment) -> None:
    """Every task has the answers of its played model, made for exactly the words that it has."""
    folder = experiment.folder / PLAYED_FOLDER
    for task in experiment.suite.tasks:
        path = folder / f"{task.spec.id}.json"
        if not path.is_file():
            raise ExperimentError(
                "ERR_RECORDING_MISSING", f"{experiment.id}: no recording for {task.spec.id}"
            )
        value = parse_strict(path.read_text(encoding="utf-8"))
        words = hashlib.sha256(task.spec.prompt.encode()).hexdigest()
        if not isinstance(value, dict) or value.get("prompt_sha256") != words:
            raise ExperimentError(
                "ERR_RECORDING_MISSING",
                f"{experiment.id}: the recording of {task.spec.id} was made for other words",
            )


def _quick_suite(experiment: Experiment, out: Path) -> Suite:
    """One task alone, as a suite of its own."""
    task = str(experiment.values["quick_task"])
    root = out / "suite"
    remove_tree(root)
    shutil.copytree(experiment.suite.root / TASKS_FOLDER / task, root / TASKS_FOLDER / task)
    return limited(experiment.id, load_suite(root), experiment.values["limits"])


@dataclass(frozen=True)
class _Runner:
    experiment: Experiment
    bench: Bench
    suite: Suite
    protocol: Mapping[str, Any]
    digest: str
    base: Path
    # The home that every attempt gets a copy of.
    home: Path | None
    purse: Purse | None

    @property
    def live(self) -> Live | None:
        return None if self.purse is None else self.purse.live

    def run(
        self, part: str, arms: Sequence[str], purpose: Purpose
    ) -> tuple[RunFacts, tuple[AttemptNumbers, ...]]:
        name, out = self.experiment.id, self.bench.out / part
        entries = self.bench.out / f"arms-{part}.json"
        write_atomically(entries, json.dumps([self._entry(arm) for arm in arms]))
        repeat = int(self.protocol["earlier_repetitions" if part == EARLIER else "repetitions"])
        self.bench.tell(
            f"{name}: the {part} run. Tasks: {len(self.suite.tasks)}, arms: {len(arms)}, "
            f"repetitions: {repeat}"
        )
        try:
            summary = run_suite(
                self.suite,
                load_arms(entries),
                out=out,
                settings=RunSettings(
                    seed=int(self.protocol["order_seed"]), repeat=repeat, output_limit=OUTPUT_LIMIT
                ),
                allow_live=frozenset(),
                tmp_base=self.base,
                host_env=os.environ,
                labels=RunLabels(f"experiment-{name}", purpose, name, "cold"),
                tell=self.bench.tell,
                stops=None if self.purse is None else self.purse.stops,
            )
        except RunStoppedError:
            if self.purse is None or self.purse.why is None:
                raise
            code, why = self.purse.why
            raise ExperimentError(code, f"{name}: {why}") from None
        run, _ = read_run(out, self.suite, part, name, tuple(summary.warnings))
        attempts = tuple(
            self._numbers(part, item, kept_of(out, item.attempt)) for item in run.attempts
        )
        if self.live is None:
            self._must_be_ours(attempts)
        return _facts(run), attempts

    def _entry(self, arm: str) -> dict[str, Any]:
        node = shutil.which("node")
        if node is None:
            raise ExperimentError("ERR_EXPERIMENT_TOOLS", "node is not installed")
        command = [node, str(HERE / "arm.ts"), self.experiment.id, arm]
        command += ["--here", str(self.experiment.folder.parent)]
        if self.home is not None:
            command += ["--prepared", str(self.home)]
        # The command has no name of a model: the Arena takes some of them for programs of others.
        if self.live is not None:
            command += ["--live", str(self.live.folder)]
        return {
            "name": arm,
            "version": f"registered-{self.digest[:12]}",
            "adapter": "generic",
            "command": command,
            "stdin": "prompt",
            "usage_dialect": "openai_chat",
            "model_id": "played" if self.live is None else str(self.live.models[0]["name"]),
            "local": self.live is None or self.live.is_local,
        }

    def _numbers(self, part: str, item: RecordedAttempt, kept: Kept) -> AttemptNumbers:
        account, values = kept.account, self.experiment.values
        # A model that could not be asked is no weakness of the arm that wanted to ask it.
        broke_off = None if self.live is None else outside(kept)
        numbers = AttemptNumbers(
            part=part,
            attempt=item.attempt,
            arm=item.arm,
            task=item.task,
            repetition=item.repetition,
            # The judge takes only a crash for something that counts against no arm.
            outcome=item.outcome if broke_off is None else CRASHED,
            incident=item.incident or broke_off is not None,
            isolation=item.isolation,
            fresh_tokens=None,
            cached_tokens=None,
            output_tokens=None,
            usd=None,
            program_ms=None,
            around_ms=None,
            turns=None,
            repeated=None,
            repairs=None,
            helpers=None,
            calls=None,
            specials=specials_of(
                values["specials"],
                {**values["tasks"][item.task], "core": values["played"].get("core_tools", [])},
                account,
                kept.final_text,
            ),
            why=broke_off or _why(item, kept, values["limits"]),
        )
        if account is None:
            return numbers
        counts = tokens_of(account)
        fresh, cached, output = counts
        total = sum(count for count in counts if count is not None)
        if item.tokens is not None and (None in counts or item.tokens != total):
            raise ExperimentError(
                "ERR_EXPERIMENT_ACCOUNT",
                f"attempt {item.attempt} has {item.tokens} tokens for the Arena and "
                f"{total} in its account",
            )
        usd = money_of(account, _models(self.experiment)) if self.live is None else account["usd"]
        return replace(
            numbers,
            fresh_tokens=fresh,
            cached_tokens=cached,
            output_tokens=output,
            usd=usd,
            program_ms=int(account["program_ms"]),
            around_ms=int(account["begin_ms"]) + int(account["end_ms"]),
            turns=int(account["turns"]),
            repeated=int(account["repeated"]),
            repairs=int(account["repairs"]),
            helpers=int(account["helpers"]),
            calls=calls_of(account),
        )

    def _must_be_ours(self, attempts: Sequence[AttemptNumbers]) -> None:
        """A recording with a gap is no weakness of an arm. The experiment says nothing then."""
        broken = [item for item in attempts if item.why is not None and OURS.match(item.why)]
        if broken:
            first = broken[0]
            raise ExperimentError(
                "ERR_EXPERIMENT_RECORDING",
                f"{len(broken)} attempts could not be played, for example {first.arm} on "
                f"{first.task}: {first.why}",
            )


def _models(experiment: Experiment) -> Mapping[str, Any]:
    """The played models with their made-up prices."""
    path = experiment.folder.parent / "models.json"
    models: Mapping[str, Any] = json.loads(path.read_text(encoding="utf-8"))["models"]
    return models


def _why(item: RecordedAttempt, kept: Kept, limits: Mapping[str, int]) -> str | None:
    # The arm itself only knows that somebody has stopped it.
    if item.outcome == "timeout":
        return f"it was stopped, because its {limits['time_limit_s']} s were over"
    if kept.failure is not None:
        return f"{kept.failure[0]}: {kept.failure[1]}"
    if item.incident:
        return "the attempt was interrupted, or it could not be graded"
    if item.over_budget:
        return f"it used more than its {limits['token_limit']} tokens"
    return None if item.outcome in ("solved", "failed") else f"it ended as {item.outcome}"


def _facts(run: RecordedRun) -> RunFacts:
    began, ended = (
        datetime.fromisoformat(text.replace("Z", "+00:00"))
        for text in (run.started_utc, run.finished_utc)
    )
    return RunFacts(
        part=run.part,
        journal_sha256=run.journal_sha256,
        judge_sha256=run.judge_sha256,
        suite_sha256=run.suite_sha256,
        started_utc=run.started_utc,
        finished_utc=run.finished_utc,
        elapsed_ms=round((ended - began).total_seconds() * 1000),
        warnings=run.warnings,
    )


def _record(experiment: Experiment, out: Path, base: Path) -> None:
    """Every run goes into the ledger that holds the registration, and the ledger counts it too."""
    with registry(out / registration.HOME, base) as kernel:
        expected = 0
        for part in (EARLIER, MAIN):
            for run in json.loads((out / part / RUNS).read_text(encoding="utf-8")):
                kernel.call("arena.record_run", {**run, "command_id": run["arena_run_id"]})
                expected += len(run["attempts"])
        counts = kernel.call("arena.report", {"experiment_id": experiment.id})
    counted = sum(int(line["count"]) for line in counts["counts"])
    if counted != expected:
        raise ExperimentError(
            "ERR_EXPERIMENT_ACCOUNT",
            f"{experiment.id}: the ledger counts {counted} attempts, and {expected} were made",
        )
