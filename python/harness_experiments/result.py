"""The result of an experiment as data: small, without a path of the computer, and enough to compute
the verdict and the report again (plan §11.4)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, fields
from functools import cached_property
from pathlib import Path
from typing import Any, Literal

from harness_eval.arena.journal import write_atomically
from harness_eval.stats import (
    AttemptRow,
    Claim,
    ComparisonPlan,
    Evaluation,
    Metric,
    Suite,
    TaskFacts,
    evaluate,
    typical_values,
)
from harness_eval.stats.plan import RATIOS
from harness_protocol.canonical import canonical_json, canonical_sha256
from harness_protocol.errors import ContractError
from harness_protocol.reader import parse_strict

from harness_experiments.errors import ExperimentError
from harness_experiments.measures import Value

FORMAT = "experiment_result/1"
RESULT_FILE = "result.json"
DIGEST = "result_sha256"
# With played models, and with the ones of the person (plan §18.0).
STATUS, STATUS_LIVE = "tested-isolated", "verified-live"
EARLIER, MAIN = "earlier", "main"

Verdict = Literal["win", "no win", "undecided"]
WORDS: Mapping[str, Verdict] = {"better": "win", "worse": "no win", "undecided": "undecided"}
# The judge gives this reason to every candidate that has not gained more than the noise, also to
# one that lost far more than it, and says of both that "the difference is not larger".
REASONS: Mapping[str, str] = {
    "gain-inside-noise": (
        "it gains nothing, or no more than two runs of the same arm differ by themselves"
    )
}


@dataclass(frozen=True)
class AttemptNumbers:
    """One attempt. None is unknown, never zero. `program_ms` is the time of the program itself and
    `around_ms` the time that the arm of the experiment needed around it."""

    part: str
    attempt: int
    arm: str
    task: str
    repetition: int
    outcome: str
    incident: bool
    isolation: str | None
    fresh_tokens: int | None
    cached_tokens: int | None
    output_tokens: int | None
    usd: float | None
    program_ms: int | None
    around_ms: int | None
    turns: int | None
    repeated: int | None
    repairs: int | None
    helpers: int | None
    calls: int | None
    specials: Mapping[str, Value]
    # Why it was no success or does not count, in a few words. None for a normal attempt.
    why: str | None

    @property
    def tokens(self) -> int | None:
        counts = (self.fresh_tokens, self.cached_tokens, self.output_tokens)
        known = [count for count in counts if count is not None]
        return sum(known) if len(known) == len(counts) else None


FIELDS = tuple(field.name for field in fields(AttemptNumbers))


@dataclass(frozen=True)
class RunFacts:
    part: str
    journal_sha256: str
    judge_sha256: str
    suite_sha256: str
    started_utc: str
    finished_utc: str
    elapsed_ms: int
    warnings: tuple[str, ...]


@dataclass(frozen=True)
class Result:
    """`settings` are the whole registered settings, so nothing else is needed to read this."""

    settings: Mapping[str, Any]
    protocol: Mapping[str, Any]
    registered_utc: str
    registration_sha256: str
    facts: tuple[TaskFacts, ...]
    runs: tuple[RunFacts, ...]
    attempts: tuple[AttemptNumbers, ...]
    computer: Mapping[str, Any]
    # What it took to make what a candidate began with, for example a record of earlier tasks.
    preparation: Mapping[str, Any] | None = None

    @property
    def id(self) -> str:
        return str(self.settings["id"])

    @property
    def is_live(self) -> bool:
        """Models of the person have answered, and not played ones."""
        return "live" in self.protocol

    @property
    def is_free(self) -> bool:
        """The models of the person cost nothing, so there is no money that could be compared."""
        return self.is_live and not self.protocol["live"]["is_paid"]

    @property
    def status(self) -> str:
        return STATUS_LIVE if self.is_live else STATUS

    @property
    def arms(self) -> tuple[str, ...]:
        """In the order of the settings: first what is compared with."""
        return tuple(self.protocol["arms"])

    def role(self, role: str) -> tuple[str, ...]:
        arms = self.settings["arms"]
        return tuple(name for name in self.arms if arms[name]["role"] == role)

    def of(self, arm: str, part: str = MAIN) -> tuple[AttemptNumbers, ...]:
        return tuple(item for item in self.attempts if item.part == part and item.arm == arm)

    def rows(self, part: str) -> list[AttemptRow]:
        run = next(run for run in self.runs if run.part == part)
        facts = {fact.task: fact for fact in self.facts}
        return [
            AttemptRow(
                task=item.task,
                family=facts[item.task].family,
                protected=facts[item.task].protected,
                repetition=item.repetition,
                run=run.journal_sha256,
                attempt=item.attempt,
                arm=item.arm,
                outcome=item.outcome,
                incident=item.incident,
                cost_usd=None if self.is_free else item.usd,
                tokens=item.tokens,
                time_ms=item.program_ms,
                suite_sha256=run.suite_sha256,
                isolation=item.isolation,
            )
            for item in self.attempts
            if item.part == part
        ]

    @cached_property
    def plan(self) -> ComparisonPlan:
        """What was declared, with the usual values of the earlier run of the baseline."""
        measure = self.settings["measure"]
        primary = Metric(measure["primary"])
        counted = [one for one in RATIOS if not (self.is_free and one is Metric.COST)]
        allowed = {Metric(name): float(factor) for name, factor in measure["allowed"].items()}
        allowed = {metric: factor for metric, factor in allowed.items() if metric in counted}
        (baseline,), (again,) = self.role("baseline"), self.role("noise")
        earlier = self.rows(EARLIER)
        return ComparisonPlan(
            claim=Claim.PROMOTION,
            primary=primary,
            baseline=baseline,
            candidates=self.role("candidate"),
            noise=((baseline, again),),
            suites=(Suite(self.runs[0].suite_sha256, self.facts),),
            repetitions=int(self.protocol["repetitions"]),
            typical={metric: typical_values(earlier, baseline, metric) for metric in counted},
            limit=float(measure["limit"]),
            target=float(measure["target"]),
            allowed=allowed,
            money_unknown=self.is_free,
        )

    @cached_property
    def evaluation(self) -> Evaluation | None:
        """What the statistics of the Arena say. None when the earlier run gave no usual values."""
        return None if self.without_usual_value else evaluate(self.rows(MAIN), self.plan)

    @cached_property
    def without_usual_value(self) -> tuple[str, ...]:
        """Tasks for which the earlier run of the baseline knows no tokens, money or time."""
        numbers = [item for item in self.attempts if item.part == EARLIER and not item.incident]
        unknown = {
            item.task for item in numbers if None in (item.tokens, item.usd, item.program_ms)
        }
        seen = {item.task for item in numbers}
        return tuple(fact.task for fact in self.facts if fact.task not in seen - unknown)

    def verdict(self, candidate: str) -> tuple[Verdict, tuple[str, ...]]:
        """The word for a person, and every reason once."""
        # No number can pay for a private note that somebody was shown (plan §11.4: zero tolerance).
        leaks = sum(int(item.specials.get("leaks") or 0) for item in self.of(candidate))
        if leaks > 0:
            return "no win", (
                f"{leaks} hidden or unconfirmed notes were shown, and none is allowed",
            )
        if self.evaluation is None:
            tasks = ", ".join(self.without_usual_value)
            return "undecided", (
                f"the earlier run of the baseline has no usual value for {tasks}, so there is "
                "nothing to compare with",
            )
        found = self.evaluation.of(candidate)
        reasons = (REASONS.get(reason.code, reason.text) for reason in found.reasons)
        return WORDS[found.verdict], tuple(dict.fromkeys(reasons))

    def to_json(self) -> dict[str, Any]:
        return {
            "format": FORMAT,
            "status": self.status,
            "settings": dict(self.settings),
            "protocol": dict(self.protocol),
            "registered_utc": self.registered_utc,
            "registration_sha256": self.registration_sha256,
            "facts": [asdict(fact) for fact in self.facts],
            "runs": [{**asdict(run), "warnings": list(run.warnings)} for run in self.runs],
            "columns": list(FIELDS),
            "attempts": [[_plain(item, name) for name in FIELDS] for item in self.attempts],
            "computer": dict(self.computer),
            "preparation": None if self.preparation is None else dict(self.preparation),
        }

    @classmethod
    def from_json(cls, value: Mapping[str, Any]) -> Result:
        try:
            if value["format"] != FORMAT or tuple(value["columns"]) != FIELDS:
                raise TypeError("another format")
            return cls(
                settings=value["settings"],
                protocol=value["protocol"],
                registered_utc=value["registered_utc"],
                registration_sha256=value["registration_sha256"],
                facts=tuple(TaskFacts(**fact) for fact in value["facts"]),
                runs=tuple(
                    RunFacts(**{**run, "warnings": tuple(run["warnings"])}) for run in value["runs"]
                ),
                attempts=tuple(
                    AttemptNumbers(**dict(zip(FIELDS, line, strict=True)))
                    for line in value["attempts"]
                ),
                computer=value["computer"],
                preparation=value["preparation"],
            )
        except (KeyError, TypeError, ValueError) as error:
            raise ExperimentError("ERR_EXPERIMENT_RECORD", "the result cannot be read") from error


def _plain(item: AttemptNumbers, name: str) -> Any:
    value = getattr(item, name)
    return dict(value) if isinstance(value, Mapping) else value


def save(result: Result, path: Path) -> None:
    """One attempt on a line, so that a person can compare two results. With its own digest, so that
    a number that somebody changes later is found."""
    value = {**result.to_json(), DIGEST: result_digest(result)}
    lines = [canonical_json(line) for line in value.pop("attempts")]
    head = canonical_json(value)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = head[:-1] + ',"attempts":[\n' + ",\n".join(lines) + "\n]}\n"
    write_atomically(path, text)


def load(path: Path) -> Result:
    try:
        value = parse_strict(path.read_text(encoding="utf-8"), 64 << 20)
    except (OSError, UnicodeDecodeError, ContractError) as error:
        raise ExperimentError("ERR_EXPERIMENT_RECORD", f"{path.name} cannot be read") from error
    if not isinstance(value, dict):
        raise ExperimentError("ERR_EXPERIMENT_RECORD", f"{path.name} is no result")
    result = Result.from_json(value)
    if value.get(DIGEST) != result_digest(result):
        raise ExperimentError(
            "ERR_EXPERIMENT_RECORD", f"{path.name} was changed after it was written"
        )
    return result


def result_digest(result: Result) -> str:
    return canonical_sha256(result.to_json())
