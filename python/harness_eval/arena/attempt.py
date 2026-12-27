"""One attempt from its start line to its last line (plan §11.3).

Whatever happens in between, the attempt ends with a line. When the arm has started, that is an end
line with a record: a program that breaks, an output nobody can read, a folder that cannot be copied
or removed. One arm can neither stop the run nor make its own attempt disappear. When the arm never
started because of us, the line says so, and it is no result of the arm.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from pathlib import Path

from harness_eval.arena.adapters import Arm, incomplete
from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.draft import FAULTS, LOST, Draft, record_of, with_digest
from harness_eval.arena.errors import ArenaError, NotStartedError, told
from harness_eval.arena.evidence import (
    TRANSCRIPT,
    WORKSPACE,
    evidence_folder,
    fresh_evidence,
    readable,
    tree_digest,
    write_incidents,
)
from harness_eval.arena.grade import Grade, filled_the_disk, grade
from harness_eval.arena.isolate import (
    AttemptFolders,
    RunPlace,
    build_env,
    make_folders,
    new_mark,
    put_away,
    write_home,
)
from harness_eval.arena.journal import Journal
from harness_eval.arena.plan import RunSettings
from harness_eval.arena.processes import Identity
from harness_eval.arena.record import utc_now
from harness_eval.arena.surroundings import Surroundings
from harness_eval.arena.task import Task
from harness_eval.arena.watch import Entry
from harness_eval.arena.workspace import keep_work, prepare_workspace
from harness_eval.usage import PriceTable, refused_numbers

# What an adapter may run into when an output has the right frame and nonsense inside.
READ_ERRORS = (ValueError, TypeError, KeyError, AttributeError, RecursionError)


@dataclass(frozen=True)
class Run:
    """What every attempt of a run shares."""

    settings: RunSettings
    out: Path
    place: RunPlace
    around: Surroundings
    host_env: Mapping[str, str]
    prices: PriceTable | None
    # Asked before each attempt: why the run stops here, or nothing.
    stops: Callable[[], str | None] | None = None
    # Asked before each attempt and after the last one: why the program of an arm is another one.
    changed: Callable[[], str | None] | None = None

    @property
    def journal(self) -> Journal:
        return self.around.journal


@dataclass(frozen=True)
class Ended:
    """`broken`: why the run is not valid any more. `again`: why the attempt says nothing about its
    arm, so that its cell has to run again. Both are empty after a sound attempt."""

    broken: tuple[str, ...] = ()
    again: str = ""
    started: bool = True


@dataclass(frozen=True)
class _Ready:
    """Everything that stands before the arm starts."""

    run_folder: Path
    evidence: Path
    folders: AttemptFolders
    env: dict[str, str]
    command: list[str]
    stdin: str | None
    start_commit: str
    before: dict[str, Entry]


def run_attempt(
    run: Run, number: int, task: Task, repetition: int, arm: Arm, noticed: Sequence[str] = ()
) -> Ended:
    """Make one attempt and write it to the journal. `noticed` is what was wrong right before it;
    that was not the doing of this arm."""
    began = time.monotonic()
    mark = new_mark()
    cell = {"task": task.spec.id, "repetition": repetition, "arm": arm.name}
    run.journal.append("start", attempt=number, folder=mark, utc=utc_now(), **cell)
    draft = Draft([mark], notes=[f"{text} (before this attempt)" for text in noticed])
    try:
        ready = _prepare(run, number, task, arm, mark)
        draft.start_commit = ready.start_commit
        with draft.kept():
            _run_arm(run, number, task, mark, ready, draft, began)
    except NotStartedError as error:
        return _not_started(run, number, error.message)
    with draft.kept():
        _look_around(run, number, ready, ready.before, draft)
    draft.read_the_end()
    with draft.kept():
        _read_output(arm, draft)
    evidence = ready.evidence
    with draft.kept():
        evidence = fresh_evidence(run.out, str(number))
        _keep(ready, evidence, draft)
    undecided = draft.verdict is None and not draft.timed_out
    if undecided and not draft.crash and not draft.ours and not draft.broken:
        _grade(run, number, task, ready, draft)
    with refused_numbers() as refused:
        attempt = record_of(arm, task, repetition, number, run.prices, draft)
    draft.notes += [text for text in refused if text not in draft.notes]
    lost = [LOST] if draft.is_lost else []
    incidents = readable([*lost, *draft.broken, *draft.crash, *draft.ours, *draft.notes])
    write_incidents(evidence, incidents)
    run.journal.append(
        "end",
        attempt=number,
        **cell,
        incidents=incidents,
        start_commit=draft.start_commit,
        verdict=draft.verdict,
        utc=utc_now(),
        result=with_digest(attempt, tree_digest(evidence)).as_json(),
    )
    for name in draft.folders:
        _clean_up(run, number, ready.run_folder / name)
    return Ended(tuple(draft.broken), draft.ours[0] if draft.is_lost else "")


def _prepare(run: Run, number: int, task: Task, arm: Arm, mark: str) -> _Ready:
    """Everything up to the start of the arm. Nothing here is the doing of the arm, so an error
    says only that the arm did not start."""
    try:
        run_folder = run.place.open()
        evidence = fresh_evidence(run.out, str(number))
        folders = make_folders(run_folder, mark)
        write_home(folders, arm.adapter.home_files)
        env = build_env(run.host_env, root=folders.root)
        prompt = task.spec.prompt
        start_commit = prepare_workspace(task.repo_dir, folders, env)
        return _Ready(
            run_folder=run_folder,
            evidence=evidence,
            folders=folders,
            env=env,
            command=arm.adapter.command(prompt),
            stdin=arm.adapter.stdin_text(prompt),
            start_commit=start_commit,
            before=run.around.before(run_folder, str(number)),
        )
    except FAULTS as error:
        raise NotStartedError(told(error)) from error


def _not_started(run: Run, number: int, reason: str) -> Ended:
    """The number of the attempt stays free, and nothing of it is kept but this line."""
    with suppress(ArenaError):
        remove_tree(evidence_folder(run.out, str(number)))
    run.journal.append("unstarted", attempt=number, reason=readable([reason])[0], utc=utc_now())
    return Ended(again=reason, started=False)


def _run_arm(
    run: Run, number: int, task: Task, mark: str, ready: _Ready, draft: Draft, began: float
) -> None:
    def started(identity: Identity) -> None:
        draft.queue_ms = round((time.monotonic() - began) * 1000)
        _journal_group(run, number, "arm", identity)

    draft.result = run_bounded(
        ready.command,
        cwd=ready.folders.work,
        env=ready.env,
        deadline_s=float(task.spec.time_limit_s),
        grace_s=run.settings.grace_s,
        output_limit=run.settings.output_limit,
        copy_dir=ready.evidence,
        stdin_text=ready.stdin,
        mark=mark,
        on_start=started,
    )
    if draft.result.disk_low and not filled_the_disk(draft.result, ready.folders.root):
        draft.result = replace(draft.result, disk_low=False)
        draft.was_stopped = True
        draft.ours.append(
            "ERR_DISK_LOW: the disk was almost full, and the arm did not fill it; it was stopped"
        )


def _journal_group(run: Run, number: int, role: str, identity: Identity) -> None:
    run.journal.append(
        "pid",
        attempt=number,
        role=role,
        pgid=identity.group,
        started=identity.started,
        boot=identity.boot,
    )


def _look_around(
    run: Run, number: int, ready: _Ready, before: dict[str, Entry], draft: Draft
) -> None:
    found = run.around.changes(before, ready.run_folder, draft.folders, str(number))
    draft.crash += found.outside
    draft.broken += found.broken


def _read_output(arm: Arm, draft: Draft) -> None:
    if draft.result is None:
        return
    with refused_numbers() as refused:
        try:
            report = arm.adapter.parse(
                draft.result.stdout.decode("utf-8", errors="replace"),
                draft.result.stderr.decode("utf-8", errors="replace"),
                draft.result.exit_code,
            )
        except READ_ERRORS as error:
            report = incomplete(f"the adapter could not read it: {type(error).__name__}")
    draft.notes += refused
    draft.report = report
    draft.text = report.final_text
    if report.complete and draft.text is None:
        draft.text = ""  # the arm said nothing at its end, and that is what gets judged
    draft.notes += report.notes if report.complete else ()
    if not report.complete:
        draft.blame("ERR_OUTPUT_UNREADABLE: " + "; ".join(report.notes))
    if report.error is not None:
        draft.blame(f"ERR_ARM_REPORTED: {report.error}")


def _keep(ready: _Ready, evidence: Path, draft: Draft) -> None:
    """Write the evidence of what the arm did, before anything judges it. Work that cannot be kept
    is judged by that: the arm left it so (decision D16)."""
    if draft.result is None:
        return
    (evidence / "stdout").write_bytes(draft.result.stdout)
    (evidence / "stderr").write_bytes(draft.result.stderr)
    if draft.text is not None:
        (evidence / TRANSCRIPT).write_text(draft.text, encoding="utf-8", errors="backslashreplace")
    problems = keep_work(ready.folders.work, evidence / WORKSPACE)
    if problems:
        draft.notes += problems
        draft.verdict = "failed"


def _grade(run: Run, number: int, task: Task, ready: _Ready, draft: Draft) -> None:
    """Judge the kept work. An error on the way is ours: the attempt has no verdict then, and it
    can be graded again."""
    evidence = ready.evidence
    mark = new_mark()
    draft.folders.append(mark)
    before = ready.before
    try:
        before = run.around.look(str(number))
        found = grade(
            task,
            evidence / WORKSPACE,
            draft.text,
            run_folder=ready.run_folder,
            mark=mark,
            host_env=run.host_env,
            grace_s=run.settings.grace_s,
            on_start=lambda identity: _journal_group(run, number, "grader", identity),
        )
    except FAULTS as error:
        found = Grade(None, (f"ERR_GRADER: {told(error)}",))
    draft.verdict = found.verdict
    draft.ungraded = found.verdict is None
    draft.isolation = found.isolation
    draft.notes += found.incidents
    # The tests ran the code of the arm, so look again before the verdict counts.
    with draft.kept():
        _look_around(run, number, ready, before, draft)
        (evidence / "grader-stdout").write_bytes(found.stdout)
        (evidence / "grader-stderr").write_bytes(found.stderr)


def _clean_up(run: Run, number: int, folder: Path) -> None:
    """Remove an attempt folder. What cannot be removed is moved out of the way and named; it never
    blocks the next attempt."""
    try:
        remove_tree(folder)
    except (ArenaError, RecursionError):
        run.journal.append("aside", attempt=number, path=put_away(folder, run.place.base))
