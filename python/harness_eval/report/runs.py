"""Makes the runs of a report with the real runner and the real graders (plan §11.3, §11.4).

The order is the protocol: the earlier run of the baseline, then the plan with its typical values,
then the main run. The digest of the plan is a label of the main run, so it stands in the first line
of its journal, before the first attempt. The limits of the main run follow from the plan.

A run that was stopped goes on: the same command with the same folder.
"""

from __future__ import annotations

import json
import platform
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from harness_protocol.canonical import canonical_json

from harness_eval.arena.journal import Journal, locked, write_atomically
from harness_eval.arena.record import Attempt
from harness_eval.arena.resume import check_evidence, read_state
from harness_eval.arena.task import Suite, load_suite
from harness_eval.report.arms import PRICES, arms_digest, load_profiles, scripted_arms
from harness_eval.report.errors import ReportError
from harness_eval.report.experiment import BASELINE, EARLIER_REPETITIONS, REPETITIONS, SUITES
from harness_eval.report.recorded import EARLIER, MAIN, Record, RecordedAttempt, RecordedRun
from harness_eval.stats import from_suites

ARMS_FOLDER = Path("evals/dev/arms")
PLAN_LABEL = "plan-"
# What a reader needs to know about an arm. Its command holds paths of this computer.
ARM_FACTS = ("version", "adapter", "usage_dialect", "model_id", "local")


@dataclass(frozen=True)
class Bench:
    """Where the runs are made: `root` is the repository and `folder` holds the results. `tell`
    gets what is going on, for a person who waits."""

    root: Path
    folder: Path
    tell: Callable[[str], None]
    tmp_base: Path | None = None

    @property
    def arms(self) -> Path:
        return self.root / ARMS_FOLDER

    def run(
        self, part: str, name: str, suite: Suite, repetitions: int, more: Sequence[str]
    ) -> tuple[RecordedRun, dict[str, Any]]:
        """One run of the arena, and what the header of its journal says."""
        out = self.folder / f"{part}-{name}"
        entries = self.folder / f"arms-{name}.json"
        write_atomically(entries, json.dumps(scripted_arms(self.arms, suite.root)))
        command = [sys.executable, "-m", "harness_eval.arena", "run"]
        command += ["--suite", str(suite.root), "--suite-id", f"evals-{name}", "--out", str(out)]
        command += ["--arms-file", str(entries), "--prices", str(self.arms / PRICES)]
        command += ["--repeat", str(repetitions), *more]
        if self.tmp_base is not None:
            command += ["--tmp-base", str(self.tmp_base)]
        self.tell(f"the {part} run on evals/{name}, {repetitions} times each task and arm")
        said = _start(command)
        return read_run(out, suite, part, name, tuple(said["warnings"]))


def make_record(
    bench: Bench,
    *,
    repetitions: int = REPETITIONS,
    earlier_repetitions: int = EARLIER_REPETITIONS,
) -> Record:
    """Make every run that is not there yet, and put the results together."""
    suites = {name: load_suite(bench.root / "evals" / name) for name in SUITES}
    bench.folder.mkdir(parents=True, exist_ok=True)
    more = ["--arms", BASELINE, "--purpose", "baseline"]
    earlier = [
        bench.run(EARLIER, name, suite, earlier_repetitions, more) for name, suite in suites.items()
    ]
    header = earlier[0][1]
    record = Record(
        suites=dict(zip(suites, from_suites(suites.values()), strict=True)),
        repetitions=repetitions,
        runs=tuple(run for run, _ in earlier),
        profiles=load_profiles(bench.arms),
        arms={},
        arms_sha256=arms_digest(bench.arms),
        prices=header["prices"],
        computer=header["hardware"],
        python_version=platform.python_version(),
    )
    # The bytes of this file have the digest that names the plan.
    write_atomically(bench.folder / "plan.json", canonical_json(record.plan.to_json()))
    main = []
    for run, _ in earlier:
        limits = bench.folder / f"limits-{run.suite}.json"
        write_atomically(limits, json.dumps(record.limits(run.limits), indent=1))
        more = ["--limits", str(limits), "--purpose", "candidate"]
        more += ["--experiment-id", PLAN_LABEL + record.plan.digest()]
        main.append(bench.run(MAIN, run.suite, suites[run.suite], repetitions, more))
    told = main[0][1]["arms"]
    arms = {name: {fact: told[name][fact] for fact in ARM_FACTS} for name in record.profiles}
    return replace(record, runs=(*record.runs, *(run for run, _ in main)), arms=arms)


def _start(command: Sequence[str]) -> dict[str, Any]:
    """Run the arena and return what it says at its end. Its messages go straight to the user."""
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as arena:
        try:
            said, _ = arena.communicate()
        except KeyboardInterrupt:
            arena.wait()  # Ctrl-C reached it too, and it stops its arm and closes its journal
            raise
    if arena.returncode != 0:
        raise ReportError("ERR_REPORT_RUN", f"the arena ended with {arena.returncode}")
    summary: dict[str, Any] = json.loads(said)
    return summary


def read_run(
    out: Path, suite: Suite, part: str, name: str, warnings: tuple[str, ...]
) -> tuple[RecordedRun, dict[str, Any]]:
    """The attempts of a finished run, from its journal and with its evidence checked. The runner
    would refuse the same things; here nothing between its end and this line can slip in."""
    with locked(out):
        journal = Journal(out)
        journal.load()
        header, lines = journal.lines[0], journal.lines[1:]
        same = header["identity"]
        settings = same["settings"]
        cells = {
            (task.spec.id, turn, arm)
            for task in suite.tasks
            for turn in range(settings["repeat"])
            for arm in same["arms"]
        }
        state = read_state(lines, cells)
        check_evidence(out, state)
    attempts = state.ordered()
    is_whole = state.done == cells and not state.invalid and state.open is None
    if not is_whole or any(item.ungraded for item in attempts):
        raise ReportError("ERR_REPORT_RUN", f"the {part} run on evals/{name} is not complete")
    label = same["labels"]["experiment_id"]
    run = RecordedRun(
        part=part,
        suite=name,
        suite_sha256=same["suite_sha256"],
        journal_sha256=journal.head["sha256"],
        plan_sha256=None if label is None else label.removeprefix(PLAN_LABEL),
        judge_sha256=same["judge_sha256"],
        python_sha256=same["python_sha256"],
        started_utc=header["run"]["started_utc"],
        finished_utc=[line["utc"] for line in lines if line["event"] == "end"][-1],
        seed=settings["seed"],
        repetitions=settings["repeat"],
        limits=same["limits"],
        warnings=warnings,
        attempts=tuple(map(_recorded, attempts)),
    )
    return run, same


def _recorded(item: Attempt) -> RecordedAttempt:
    record, usage = item.record, item.record.usage
    return RecordedAttempt(
        attempt=record.attempt,
        arm=item.arm,
        task=record.task_id,
        repetition=record.repetition,
        outcome=record.outcome,
        incident=item.interrupted or item.ungraded,
        over_budget=item.over_budget,
        input_uncached_tokens=usage.input_uncached_tokens,
        input_cached_tokens=usage.input_cached_tokens,
        output_tokens=usage.output_tokens,
        cost_usd=usage.cost_usd,
        wall_ms=record.wall_ms,
        isolation=record.isolation,
        evidence_sha256=record.evidence_sha256,
    )
