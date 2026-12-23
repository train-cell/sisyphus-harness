"""One attempt from its start line to its end line (plan §11.3).

Whatever happens in between, the attempt ends with an end line: a program that does not start, an
output nobody can read, a folder that cannot be copied or removed. One arm can neither stop the
run nor make its own attempt disappear.
"""

from __future__ import annotations

import subprocess
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from harness_protocol.arena_run_generated import ArenaAttempt, AttemptOutcome
from harness_protocol.errors import ContractError
from harness_protocol.run_generated import Usage

from harness_eval.arena.adapters import AdapterReport, Arm, incomplete, unknown_usage
from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.cleanup import remove_tree, set_aside
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import (
    EVIDENCE,
    TRANSCRIPT,
    WORKSPACE,
    fresh_evidence,
    readable,
    tree_digest,
    write_incidents,
)
from harness_eval.arena.grade import Verdict, grade
from harness_eval.arena.guard import Guard
from harness_eval.arena.isolate import build_env, make_folders, new_mark
from harness_eval.arena.journal import LOCK, TOUCHED, Journal
from harness_eval.arena.plan import RunSettings
from harness_eval.arena.processes import Identity, describe
from harness_eval.arena.record import Attempt, Metrics, utc_now
from harness_eval.arena.task import Task
from harness_eval.arena.watch import Entry, changed, snapshot
from harness_eval.arena.workspace import keep_work, prepare_workspace
from harness_eval.usage import PriceTable, cost_of

# What an adapter may run into when an output has the right frame and nonsense inside.
READ_ERRORS = (ValueError, TypeError, KeyError, AttributeError, RecursionError)
# Every way in which a step of an attempt can fail, also through a fault of the runner itself.
FAULTS = (
    ArithmeticError,
    AssertionError,
    AttributeError,
    ContractError,
    LookupError,
    MemoryError,
    OSError,
    RuntimeError,
    TypeError,
    ValueError,
    subprocess.SubprocessError,
)


@dataclass(frozen=True)
class Run:
    """What every attempt of a run shares."""

    settings: RunSettings
    out: Path
    journal: Journal
    run_folder: Path
    tmp_base: Path
    host_env: Mapping[str, str]
    watch: tuple[Path, ...]
    guard: Guard
    prices: PriceTable | None

    def look(self) -> dict[str, Entry]:
        folders = (*self.watch, self.guard.suite.root, self.out)
        return snapshot(folders, skip=(*self.journal.own_files, self.out / LOCK))


@dataclass
class _Draft:
    """What is known about the attempt so far. `folders` are the names of its folders."""

    folders: list[str]
    crash: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    broken: list[str] = field(default_factory=list)
    report: AdapterReport | None = None
    text: str | None = None
    result: RunResult | None = None
    queue_ms: int | None = None
    start_commit: str | None = None
    verdict: Verdict | None = None
    ungraded: bool = False
    isolation: str | None = None


def run_attempt(run: Run, number: int, task: Task, repetition: int, arm: Arm) -> list[str]:
    """Make one attempt and write it to the journal. Returns why the run is not valid any more,
    which is empty in a sound run."""
    began = time.monotonic()
    mark = new_mark()
    cell = {"task": task.spec.id, "repetition": repetition, "arm": arm.name}
    run.journal.append(
        "start", attempt=number, folder=mark, since=int(time.time()), utc=utc_now(), **cell
    )
    draft = _Draft([mark])
    with _kept(draft):
        _run_arm(run, number, task, arm, mark, draft, began)
    evidence = fresh_evidence(run.out, str(number))
    with _kept(draft):
        _keep(run, mark, evidence, draft)
        undecided = draft.verdict is None and not _timed_out(draft)
        if undecided and not draft.crash and not draft.broken:
            _grade(run, number, task, evidence, draft)
    usage = _usage(run, arm, draft)
    over_budget = _over_budget(task, usage, draft)
    incidents = readable([*draft.broken, *draft.crash, *draft.notes])
    write_incidents(evidence, incidents)
    attempt = _attempt(
        arm, task, repetition, number, draft, usage, over_budget, tree_digest(evidence)
    )
    run.journal.append(
        "end",
        attempt=number,
        **cell,
        incidents=incidents,
        start_commit=draft.start_commit,
        verdict=draft.verdict,
        utc=utc_now(),
        result=attempt.as_json(),
    )
    for name in draft.folders:
        _clean_up(run, number, name)
    return draft.broken


@contextmanager
def _kept(draft: _Draft) -> Iterator[None]:
    """Turn an error into an incident of the attempt, so that it cannot end the run and lose the
    attempt. Ctrl-C goes through."""
    try:
        yield
    except ArenaError as error:
        draft.crash.append(str(error))
    except FAULTS as error:
        draft.crash.append(f"ERR_ATTEMPT: {type(error).__name__}: {error}")


def _run_arm(
    run: Run, number: int, task: Task, arm: Arm, mark: str, draft: _Draft, began: float
) -> None:
    folders = make_folders(run.run_folder, mark)
    env = build_env(run.host_env, root=folders.root)
    draft.start_commit = prepare_workspace(task.repo_dir, folders, env)
    before = run.look()

    def started(identity: Identity) -> None:
        draft.queue_ms = round((time.monotonic() - began) * 1000)
        _journal_group(run, number, "arm", identity)

    prompt = task.spec.prompt
    result = run_bounded(
        arm.adapter.command(prompt),
        cwd=folders.work,
        env=env,
        deadline_s=float(task.spec.time_limit_s),
        grace_s=run.settings.grace_s,
        output_limit=run.settings.output_limit,
        log_dir=folders.log,
        stdin_text=arm.adapter.stdin_text(prompt),
        mark=mark,
        on_start=started,
    )
    draft.result = result
    _check_surroundings(run, before, draft)
    _judge_end(result, draft)
    try:
        report = arm.adapter.parse(
            result.stdout.decode("utf-8", errors="replace"),
            result.stderr.decode("utf-8", errors="replace"),
            result.exit_code,
        )
    except READ_ERRORS as error:
        report = incomplete(f"the adapter could not read it: {type(error).__name__}")
    draft.report = report
    draft.text = report.final_text
    if report.complete and draft.text is None and arm.adapter.tells_final_text:
        draft.text = ""  # the arm said nothing at its end, and that is what gets judged
    draft.notes += report.notes if report.complete else ()
    if not report.complete:
        draft.crash.append("ERR_OUTPUT_UNREADABLE: " + "; ".join(report.notes))
    if report.error is not None:
        draft.crash.append(f"ERR_ARM_REPORTED: {report.error}")


def _journal_group(run: Run, number: int, role: str, identity: Identity) -> None:
    run.journal.append(
        "pid",
        attempt=number,
        role=role,
        pgid=identity.group,
        started=identity.started,
        boot=identity.boot,
    )


def _check_surroundings(run: Run, before: dict[str, Entry], draft: _Draft) -> None:
    """Notice what a program changed outside its folder. A change of the journal is undone. A
    change of the judge or of the evidence of another attempt cannot be undone: the run ends."""
    if run.journal.restore():
        draft.crash.append(TOUCHED)
    outside = changed(before, run.look())
    draft.crash += [f"ERR_OUTSIDE_WRITE: {path}" for path in outside]
    evidence = str(run.out / EVIDENCE)
    if any(path in before and path.startswith(evidence) for path in outside):
        draft.broken.append("ERR_EVIDENCE_CHANGED: the evidence of an earlier attempt was changed")
    problem = run.guard.problem()
    if problem is not None:
        draft.broken.append(problem)


def _judge_end(result: RunResult, draft: _Draft) -> None:
    """How the program ended, apart from what it did."""
    if result.output_exceeded:
        draft.crash.append("ERR_OUTPUT_LIMIT: the output was above the limit; the arm was stopped")
    if result.disk_low:
        draft.crash.append("ERR_DISK_LOW: the disk was almost full; the arm was stopped")
    if result.leftovers:
        draft.crash.append(
            "ERR_LEFTOVER_PROCESSES: processes of the arm outlived it and were stopped: "
            + describe(result.leftovers)
        )
    if result.not_proven:
        draft.crash.append(
            "ERR_LEFTOVER_NOT_PROVEN: processes stand in the attempt folder, but nothing proves "
            f"that they are ours, so they were not stopped: {describe(result.not_proven)}"
        )
    if result.not_stopped:
        draft.crash.append(f"ERR_NOT_STOPPED: alive after SIGKILL: {describe(result.not_stopped)}")
    if result.stdin_refused:
        draft.notes.append("ERR_STDIN_REFUSED: the arm closed its input before the prompt was read")
    if not result.timed_out and result.exit_code != 0:
        draft.crash.append(f"ERR_EXIT: exit code {result.exit_code}")


def _timed_out(draft: _Draft) -> bool:
    return draft.result is not None and draft.result.timed_out


def _keep(run: Run, mark: str, evidence: Path, draft: _Draft) -> None:
    """Write the evidence of what the arm did, before anything judges it. Work that cannot be kept
    is judged by that: the arm left it so (decision D16)."""
    if draft.result is None:
        return
    (evidence / "stdout").write_bytes(draft.result.stdout)
    (evidence / "stderr").write_bytes(draft.result.stderr)
    if draft.text is not None:
        (evidence / TRANSCRIPT).write_text(draft.text, encoding="utf-8", errors="backslashreplace")
    problems = keep_work(run.run_folder / mark / "work", evidence / WORKSPACE)
    if problems:
        draft.notes += problems
        draft.verdict = "failed"


def _grade(run: Run, number: int, task: Task, evidence: Path, draft: _Draft) -> None:
    before = run.look()
    mark = new_mark()
    draft.folders.append(mark)
    found = grade(
        task,
        evidence / WORKSPACE,
        draft.text,
        run_folder=run.run_folder,
        mark=mark,
        host_env=run.host_env,
        grace_s=run.settings.grace_s,
        on_start=lambda identity: _journal_group(run, number, "grader", identity),
    )
    # The tests ran the code of the arm, so look again before the verdict counts.
    _check_surroundings(run, before, draft)
    draft.verdict = found.verdict
    draft.ungraded = found.verdict is None
    draft.isolation = found.isolation
    draft.notes += found.incidents
    (evidence / "grader-stdout").write_bytes(found.stdout)
    (evidence / "grader-stderr").write_bytes(found.stderr)


def _usage(run: Run, arm: Arm, draft: _Draft) -> Usage:
    """The tokens and their cost. Unknown is recorded as unknown, never as zero."""
    report = draft.report
    usage = report.usage if report is not None and report.usage is not None else unknown_usage()
    durations = report.write_durations if report is not None else None
    return cost_of(usage, arm.model_id, run.prices, local=arm.local, write_durations=durations)


def _over_budget(task: Task, usage: Usage, draft: _Draft) -> bool | None:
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


def _outcome(draft: _Draft, over_budget: bool | None) -> AttemptOutcome:
    if _timed_out(draft):
        return "timeout"
    if draft.crash or draft.broken or draft.verdict is None:
        return "crashed"
    if over_budget:
        return "failed"
    return draft.verdict


def _attempt(
    arm: Arm,
    task: Task,
    repetition: int,
    number: int,
    draft: _Draft,
    usage: Usage,
    over_budget: bool | None,
    digest: str,
) -> Attempt:
    report, result = draft.report, draft.result
    wall_ms = None if result is None else round(result.seconds * 1000)
    record = ArenaAttempt(
        task_id=task.spec.id,
        repetition=repetition,
        attempt=number,
        outcome=_outcome(draft, over_budget),
        turns=None if report is None else report.turns,
        tool_errors=None if report is None else report.tool_errors,
        wall_ms=wall_ms,
        evidence_sha256=digest,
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
    # Only an attempt that nothing else spoiled waits for a second grading.
    ungraded = draft.ungraded and not draft.crash and not draft.broken
    return Attempt(
        arm.name,
        record,
        metrics,
        ungraded=ungraded,
        over_budget=over_budget,
        isolation=draft.isolation,
    )


def _clean_up(run: Run, number: int, mark: str) -> None:
    """Remove the attempt folder. What cannot be removed is moved out of the way and named; it
    never blocks the next attempt."""
    folder = run.run_folder / mark
    try:
        remove_tree(folder)
        return
    except (ArenaError, RecursionError):
        place = str(folder)
    try:
        place = str(set_aside(folder, run.tmp_base))
    except OSError as error:
        # It stays where it is. The report names the place, so nothing is hidden.
        place = f"{place} ({error.strerror})"
    run.journal.append("aside", attempt=number, path=place)
