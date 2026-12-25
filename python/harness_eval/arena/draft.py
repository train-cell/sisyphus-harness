"""What is known about an attempt while it runs, and how that becomes its record.

Three lists say why an attempt is no plain result. `crash`: the arm did it, and the attempt counts
as crashed. `ours`: the machine or we did it after the arm had started, so the attempt says nothing
about the arm and its cell runs again. `broken`: the judge or older evidence was changed, so the
whole run is not valid any more.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from subprocess import SubprocessError

from harness_protocol.arena_run_generated import ArenaAttempt, AttemptOutcome
from harness_protocol.errors import ContractError
from harness_protocol.run_generated import Usage

from harness_eval.arena.adapters import AdapterReport, Arm, unknown_usage
from harness_eval.arena.bounded import RunResult
from harness_eval.arena.errors import ArenaError, NotStartedError, of_the_machine, told
from harness_eval.arena.grade import Verdict
from harness_eval.arena.processes import describe
from harness_eval.arena.record import Attempt, Metrics
from harness_eval.arena.task import Task
from harness_eval.usage import PriceTable, cost_of

# Every way in which a step of an attempt can fail, also through a fault of the runner itself.
FAULTS = (
    ArenaError,
    ArithmeticError,
    AssertionError,
    AttributeError,
    ContractError,
    LookupError,
    MemoryError,
    OSError,
    RuntimeError,
    SubprocessError,
    TypeError,
    ValueError,
)
NO_DIGEST = "0" * 64
LOST = (
    "ERR_ATTEMPT_LOST: the machine gave up during this attempt, so it says nothing about the arm; "
    "it is kept, and its cell runs again"
)


@dataclass
class Draft:
    """`folders` are the names of the attempt folders that were made. `was_stopped`: we stopped the
    arm for a reason that is not its own, so how it ended and what it could not say is not its
    doing either."""

    folders: list[str]
    crash: list[str] = field(default_factory=list)
    ours: list[str] = field(default_factory=list)
    broken: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    report: AdapterReport | None = None
    text: str | None = None
    result: RunResult | None = None
    queue_ms: int | None = None
    start_commit: str | None = None
    verdict: Verdict | None = None
    ungraded: bool = False
    was_stopped: bool = False
    isolation: str | None = None

    @property
    def timed_out(self) -> bool:
        return self.result is not None and self.result.timed_out

    @property
    def is_lost(self) -> bool:
        """Whether nothing can be said about the arm. What it did itself counts first."""
        return bool(self.ours) and not (self.crash or self.broken or self.timed_out)

    @contextmanager
    def kept(self) -> Iterator[None]:
        """Turn an error of a step into an incident of the attempt, so that it can neither end the
        run nor lose the attempt. Ctrl-C goes through."""
        try:
            yield
        except NotStartedError:
            raise
        except FAULTS as error:
            (self.ours if of_the_machine(error) else self.crash).append(told(error))

    def read_the_end(self) -> None:
        """How the program ended, apart from what it did."""
        result = self.result
        if result is None:
            return
        for holds, text in _endings(result):
            if holds:
                self.crash.append(text)
        if result.stdin_refused:
            self.notes.append(
                "ERR_STDIN_REFUSED: the arm closed its input before the prompt was read"
            )
        if not result.timed_out and result.exit_code != 0:
            self.blame(f"ERR_EXIT: exit code {result.exit_code}")

    def blame(self, text: str) -> None:
        """Something at the end of the arm that counts against it, unless we ended it."""
        (self.notes if self.was_stopped else self.crash).append(text)


def _endings(result: RunResult) -> Sequence[tuple[object, str]]:
    return (
        (
            result.output_exceeded,
            "ERR_OUTPUT_LIMIT: the output was above the limit; the arm was stopped",
        ),
        (result.disk_low, "ERR_DISK_LOW: the arm filled the disk; it was stopped"),
        (
            result.too_many,
            "ERR_PROCESS_LIMIT: the arm left no room for another process; it was stopped",
        ),
        (
            result.leftovers,
            "ERR_LEFTOVER_PROCESSES: processes of the arm outlived it and were stopped: "
            + describe(result.leftovers),
        ),
        (
            result.not_proven,
            "ERR_LEFTOVER_NOT_PROVEN: processes stand in the attempt folder or use a file of it, "
            "but nothing proves that they are ours, so they were not stopped: "
            + describe(result.not_proven),
        ),
        (
            result.not_stopped,
            f"ERR_NOT_STOPPED: alive after SIGKILL: {describe(result.not_stopped)}",
        ),
        (
            result.output_held,
            "ERR_OUTPUT_HELD: a program that cannot be found still has the output of the arm",
        ),
    )


def _usage(arm: Arm, prices: PriceTable | None, draft: Draft) -> Usage:
    """The tokens and their cost. Unknown is recorded as unknown, never as zero."""
    report = draft.report
    usage = report.usage if report is not None and report.usage is not None else unknown_usage()
    durations = report.write_durations if report is not None else None
    return cost_of(usage, arm.model_id, prices, local=arm.local, write_durations=durations)


def _over_budget(task: Task, usage: Usage, draft: Draft) -> bool | None:
    """Whether the arm used more tokens than the task allows: fresh and cached input and output.
    The known counts are enough to say yes; to say no, every count must be known."""
    counts = (usage.input_uncached_tokens, usage.input_cached_tokens, usage.output_tokens)
    known = sum(count for count in counts if count is not None)
    if known > task.spec.token_limit:
        draft.notes.append(
            f"ERR_TOKEN_LIMIT: at least {known} tokens, the task allows {task.spec.token_limit}"
        )
        return True
    return None if None in counts else False


def _outcome(draft: Draft, over_budget: bool | None) -> AttemptOutcome:
    if draft.timed_out:
        return "timeout"
    if draft.crash or draft.ours or draft.broken or draft.verdict is None:
        return "crashed"
    if over_budget:
        return "failed"
    return draft.verdict


def _record(
    arm: Arm, task: Task, repetition: int, number: int, prices: PriceTable | None, draft: Draft
) -> Attempt:
    usage = _usage(arm, prices, draft)
    over_budget = _over_budget(task, usage, draft)
    report, result = draft.report, draft.result
    wall_ms = None if result is None else round(result.seconds * 1000)
    record = ArenaAttempt(
        task_id=task.spec.id,
        repetition=repetition,
        attempt=number,
        outcome=_outcome(draft, over_budget),
        isolation=draft.isolation,
        turns=None if report is None else report.turns,
        tool_errors=None if report is None else report.tool_errors,
        wall_ms=wall_ms,
        evidence_sha256=NO_DIGEST,
        usage=usage,
    )
    metrics = Metrics(
        queue_ms=draft.queue_ms,
        wall_ms=wall_ms,
        peak_memory_bytes=None if result is None else result.peak_memory_bytes,
        first_token_ms=None if report is None else report.first_token_ms,
        human_corrections=None if report is None else report.human_corrections,
        false_blocks=None if report is None else report.false_blocks,
    )
    return Attempt(
        arm.name,
        record,
        metrics,
        interrupted=draft.is_lost,
        # Only an attempt that nothing else spoiled waits for a second grading.
        ungraded=draft.ungraded and not (draft.crash or draft.ours or draft.broken),
        over_budget=over_budget,
    )


def record_of(
    arm: Arm, task: Task, repetition: int, number: int, prices: PriceTable | None, draft: Draft
) -> Attempt:
    """The record of the attempt, still without the digest of its evidence. What the arm said about
    itself can never prevent it: a report that does not fit is left out, and that is an incident."""
    try:
        return _record(arm, task, repetition, number, prices, draft)
    except FAULTS as error:
        draft.crash.append(
            f"ERR_RECORD: what the arm reported does not fit a record: {told(error)}"
        )
        draft.report = None
        return _record(arm, task, repetition, number, prices, draft)


def with_digest(attempt: Attempt, digest: str) -> Attempt:
    record = attempt.record.model_copy(update={"evidence_sha256": digest})
    return replace(attempt, record=record)
