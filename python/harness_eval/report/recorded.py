"""The stored attempts behind a report: small, without a path of the computer, and with digests.

One folder holds a table of attempts (CSV) for each run and `record.json` with everything else: the
suites, the declared plan, the arms, the limits, and for each run the digest of its journal and of
its table. The report is computed from these files alone, so anybody can compute it again.

What makes them more than numbers in a file: the evidence digest of each attempt covers what the arm
printed and left behind and what the grader said. The arms are scripts, so a run today gives the
same digests. The whole evidence and the journals stay on the computer that made the run.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, fields, replace
from functools import cached_property
from pathlib import Path, PurePosixPath
from typing import Any

from harness_protocol.canonical import canonical_json

from harness_eval.arena.journal import write_atomically
from harness_eval.arena.limits import Limits
from harness_eval.report.errors import ReportError
from harness_eval.report.experiment import ARMS, BASELINE, SUITES, declare, limits_for
from harness_eval.stats import (
    AttemptRow,
    ComparisonPlan,
    Evaluation,
    Metric,
    StatsError,
    Suite,
    TaskFacts,
    evaluate,
    typical_values,
)

# Where the stored attempts of the report lie in the repository.
FOLDER = PurePosixPath("evals/dev/arms/recorded")
RECORD = "record.json"
VERSION = 1
EARLIER, MAIN = "earlier", "main"
PARTS = (EARLIER, MAIN)


@dataclass(frozen=True)
class RecordedAttempt:
    """One attempt as the journal has it. None is unknown and never zero. `incident` means that the
    fault was ours. `isolation` is the wall around the judged code, None when no judged code ran."""

    attempt: int
    arm: str
    task: str
    repetition: int
    outcome: str
    incident: bool
    over_budget: bool | None
    input_uncached_tokens: int | None
    input_cached_tokens: int | None
    output_tokens: int | None
    cost_usd: float | None
    wall_ms: int | None
    isolation: str | None
    evidence_sha256: str

    @property
    def tokens(self) -> int | None:
        counts = (self.input_uncached_tokens, self.input_cached_tokens, self.output_tokens)
        known = [count for count in counts if count is not None]
        return sum(known) if len(known) == len(counts) else None


COLUMNS = tuple(field.name for field in fields(RecordedAttempt))


@dataclass(frozen=True)
class RecordedRun:
    """One run of the arena: a part of the experiment on one suite. `plan_sha256` stood in the
    header of its journal before its first attempt; the earlier run has none."""

    part: str
    suite: str
    suite_sha256: str
    journal_sha256: str
    plan_sha256: str | None
    judge_sha256: str
    python_sha256: str
    started_utc: str
    finished_utc: str
    seed: int
    repetitions: int
    limits: Limits
    warnings: tuple[str, ...]
    attempts: tuple[RecordedAttempt, ...]

    @property
    def table(self) -> str:
        """The name of its file."""
        return f"{self.part}-{self.suite}.csv"


@dataclass(frozen=True)
class Record:
    """Everything that a report is computed from. `profiles` says what each script does, and
    `arms_sha256` covers the scripts themselves."""

    suites: Mapping[str, Suite]
    repetitions: int
    runs: tuple[RecordedRun, ...]
    profiles: Mapping[str, Mapping[str, float]]
    arms: Mapping[str, Mapping[str, Any]]
    arms_sha256: str
    prices: Mapping[str, Any]
    computer: Mapping[str, Any]
    python_version: str

    def part(self, name: str) -> tuple[RecordedRun, ...]:
        return tuple(run for run in self.runs if run.part == name)

    def rows(self, part: str) -> list[AttemptRow]:
        """The attempts as the statistics read them."""
        return [row for run in self.part(part) for row in self._rows(run)]

    def _rows(self, run: RecordedRun) -> Iterator[AttemptRow]:
        facts = {task.task: task for task in self.suites[run.suite].tasks}
        for item in run.attempts:
            if item.task not in facts:
                raise ReportError("ERR_REPORT_RECORD", f"{run.suite} has no task {item.task!r}")
            yield AttemptRow(
                task=item.task,
                family=facts[item.task].family,
                protected=facts[item.task].protected,
                repetition=item.repetition,
                run=run.journal_sha256,
                attempt=item.attempt,
                arm=item.arm,
                outcome=item.outcome,
                incident=item.incident,
                cost_usd=item.cost_usd,
                tokens=item.tokens,
                time_ms=item.wall_ms,
                suite_sha256=run.suite_sha256,
                isolation=item.isolation,
            )

    @cached_property
    def plan(self) -> ComparisonPlan:
        """The plan of the main run, made again from the earlier run."""
        suites = tuple(self.suites[name] for name in SUITES)
        return declare(suites, self.rows(EARLIER), self.repetitions)

    @cached_property
    def result(self) -> Evaluation:
        """What the statistics say to the main run."""
        return evaluate(self.rows(MAIN), self.plan)

    def check(self) -> None:
        """Refuse a record whose parts do not belong together."""
        found = [(run.part, run.suite) for run in self.runs]
        if found != [(part, suite) for part in PARTS for suite in SUITES]:
            raise ReportError("ERR_REPORT_RECORD", "each part has one run on each suite, in order")
        if tuple(self.arms) != ARMS or tuple(self.profiles) != ARMS:
            raise ReportError("ERR_REPORT_RECORD", f"the arms are {', '.join(ARMS)}")
        if len({(run.judge_sha256, run.python_sha256) for run in self.runs}) != 1:
            raise ReportError("ERR_REPORT_RECORD", "the runs were not judged by the same code")
        for run in self.runs:
            if run.suite_sha256 != self.suites[run.suite].sha256:
                raise ReportError("ERR_REPORT_RECORD", f"{run.table} is a run of another suite")
        own = {run.suite: run.limits for run in self.part(EARLIER)}
        for run in self.part(MAIN):
            if run.plan_sha256 != self.plan.digest():
                raise ReportError(
                    "ERR_REPORT_PLAN",
                    f"{run.table} was made for the plan {run.plan_sha256}, and the earlier run "
                    f"gives the plan {self.plan.digest()}",
                )
            if run.limits != self.limits(own[run.suite]):
                raise ReportError(
                    "ERR_REPORT_LIMITS", f"{run.table} had other limits than its plan declares"
                )

    def limits(self, own: Limits) -> dict[str, dict[str, int]]:
        """The limits of the main run on the suite whose task files allow `own`."""
        time_ms = typical_values(self.rows(EARLIER), BASELINE, Metric.TIME)
        return limits_for(self.plan.typical[Metric.TOKENS], time_ms, own)


def save(record: Record, folder: Path) -> None:
    """Write the tables first and the record with their digests last. A stop in between leaves a
    folder that `load` refuses."""
    record.check()
    folder.mkdir(parents=True, exist_ok=True)
    runs = []
    for run in record.runs:
        text = _table(run.attempts)
        write_atomically(folder / run.table, text)
        shown = {name: value for name, value in vars(run).items() if name != "attempts"}
        runs.append(shown | {"table_sha256": _digest(text.encode("utf-8"))})
    data = {
        "version": VERSION,
        "suites": {
            name: {"sha256": suite.sha256, "tasks": [asdict(task) for task in suite.tasks]}
            for name, suite in record.suites.items()
        },
        "repetitions": record.repetitions,
        "plan": record.plan.to_json(),
        "arms": record.arms,
        "arms_sha256": record.arms_sha256,
        "profiles": record.profiles,
        "prices": record.prices,
        "computer": record.computer,
        "python_version": record.python_version,
        "runs": runs,
    }
    write_atomically(folder / RECORD, json.dumps(data, ensure_ascii=False, indent=1) + "\n")


def load(folder: Path) -> Record:
    """Read a record and refuse one that was changed or does not fit together."""
    try:
        data = json.loads((folder / RECORD).read_text(encoding="utf-8"))
        if data["version"] != VERSION:
            raise ReportError("ERR_REPORT_RECORD", f"the record has the version {data['version']}")
        record = _record(data, folder)
        record.check()
        if canonical_json(data["plan"]) != canonical_json(record.plan.to_json()):
            raise ReportError("ERR_REPORT_PLAN", "the stored plan is not the one of these runs")
    except StatsError as error:
        raise ReportError("ERR_REPORT_RECORD", str(error)) from error
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        said = f"{type(error).__name__}: {error}"
        raise ReportError("ERR_REPORT_RECORD", f"the record cannot be read: {said}") from error
    return record


def record_digest(folder: Path) -> str:
    """The digest of `record.json`, which holds the digests of all tables."""
    return _digest((folder / RECORD).read_bytes())


def _record(data: Mapping[str, Any], folder: Path) -> Record:
    suites = {
        name: Suite(suite["sha256"], tuple(TaskFacts(**task) for task in suite["tasks"]))
        for name, suite in data["suites"].items()
    }
    kept = (
        *("repetitions", "arms", "arms_sha256", "profiles", "prices", "computer"),
        "python_version",
    )
    runs = tuple(_run(dict(entry), folder) for entry in data["runs"])
    return Record(suites=suites, runs=runs, **{name: data[name] for name in kept})


def _run(entry: dict[str, Any], folder: Path) -> RecordedRun:
    digest = entry.pop("table_sha256")
    entry["warnings"] = tuple(entry["warnings"])
    run = RecordedRun(**entry, attempts=())
    raw = (folder / run.table).read_bytes()
    if _digest(raw) != digest:
        raise ReportError("ERR_REPORT_RECORD", f"{run.table} was changed after the run")
    return replace(run, attempts=_attempts(raw.decode("utf-8"), run.table))


def _digest(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _table(attempts: Sequence[RecordedAttempt]) -> str:
    target = io.StringIO()
    writer = csv.writer(target, lineterminator="\n")
    writer.writerow(COLUMNS)
    for item in attempts:
        writer.writerow([_text(getattr(item, name)) for name in COLUMNS])
    return target.getvalue()


def _text(value: object) -> str:
    """An empty cell is unknown. A float has all its digits."""
    if value is None:
        return ""
    return json.dumps(value) if isinstance(value, bool | float) else str(value)


def _attempts(text: str, name: str) -> tuple[RecordedAttempt, ...]:
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    if tuple(next(reader, ())) != COLUMNS:
        raise ReportError("ERR_REPORT_RECORD", f"{name} has other columns")
    return tuple(_attempt(cells) for cells in reader)


def _attempt(cells: Sequence[str]) -> RecordedAttempt:
    cell = dict(zip(COLUMNS, cells, strict=True))

    def whole(name: str) -> int | None:
        return int(cell[name]) if cell[name] else None

    return RecordedAttempt(
        attempt=int(cell["attempt"]),
        arm=cell["arm"],
        task=cell["task"],
        repetition=int(cell["repetition"]),
        outcome=cell["outcome"],
        incident=_is_true(cell["incident"]),
        over_budget=_is_true(cell["over_budget"]) if cell["over_budget"] else None,
        input_uncached_tokens=whole("input_uncached_tokens"),
        input_cached_tokens=whole("input_cached_tokens"),
        output_tokens=whole("output_tokens"),
        cost_usd=float(cell["cost_usd"]) if cell["cost_usd"] else None,
        wall_ms=whole("wall_ms"),
        isolation=cell["isolation"] or None,
        evidence_sha256=cell["evidence_sha256"],
    )


def _is_true(text: str) -> bool:
    if text not in ("true", "false"):
        raise ValueError(f"{text!r} is not true or false")
    return text == "true"
