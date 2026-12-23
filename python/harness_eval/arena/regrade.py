"""Grades attempts again whose grader could not run (decision D13).

The work of the arm is judged from its kept evidence, so the arm does not run again and gets no
second chance. The journal keeps the first line of the attempt and adds one with the verdict.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path

from harness_protocol.arena_run_generated import ArenaAttempt
from harness_protocol.decode import decode, encode_named

from harness_eval.arena.bounded import SETTLE_S
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import (
    TRANSCRIPT,
    WORKSPACE,
    evidence_folder,
    fresh_evidence,
    readable,
    tree_digest,
    write_incidents,
)
from harness_eval.arena.grade import grade
from harness_eval.arena.guard import Guard
from harness_eval.arena.isolate import close_run_folder, new_mark, open_run_folder, run_folder_of
from harness_eval.arena.journal import TOUCHED, Journal, locked
from harness_eval.arena.processes import stop_recorded
from harness_eval.arena.record import utc_now
from harness_eval.arena.resume import CellKey, State, check_evidence, read_state
from harness_eval.arena.runner import RunSummary, write_report
from harness_eval.arena.task import Suite


def _planned(header: Mapping[str, object], suite: Suite) -> set[CellKey]:
    same = header["identity"]
    assert isinstance(same, dict)
    if same["suite_sha256"] != suite.digest:
        raise ArenaError("ERR_RUN_MISMATCH", "this folder holds a run of another suite")
    repeat = range(same["settings"]["repeat"])
    return {(t.spec.id, turn, arm) for t in suite.tasks for turn in repeat for arm in same["arms"]}


def _stop_what_is_left(folder: Path) -> list[str]:
    """Stop the graders of an earlier grading that was killed: its folder is still there. They began
    after the last change of that folder, which is the new folder of the grader."""
    if not folder.is_dir():
        return []
    return stop_recorded([], folder.name, int(folder.stat().st_mtime), SETTLE_S)


def regrade(suite: Suite, out: Path, host_env: Mapping[str, str]) -> RunSummary:
    """Grade every attempt without a verdict, then write the report again. The code of the graders
    may be a newer one than in the run: a fault in it is the usual reason for this step. Its digest
    is written next to the verdict."""
    out = out.resolve()
    with locked(out):
        journal = Journal(out)
        journal.load()
        if not journal.lines or journal.lines[0].get("event") != "header":
            raise ArenaError("ERR_RUN_MISSING", "this folder holds no run")
        cells = _planned(journal.lines[0], suite)
        state = read_state(journal.lines[1:], cells)
        check_evidence(out, state)
        if state.open is not None:
            raise ArenaError("ERR_RUN_OPEN", "an attempt is still open; resume the run first")
        tasks = {task.spec.id: task for task in suite.tasks}
        info = journal.lines[0]["run"]
        folder = run_folder_of(Path(info["tmp_base"]), info["token"])
        left = _stop_what_is_left(folder)
        close_run_folder(folder)
        open_run_folder(folder)
        guard = Guard(suite)
        done = 0
        for number, old in sorted(state.attempts.items()):
            if not old.ungraded:
                continue
            kept = evidence_folder(out, str(number))
            text = kept / TRANSCRIPT
            name = f"{number}-grade-1"
            found = grade(
                tasks[old.record.task_id],
                kept / WORKSPACE,
                text.read_text(encoding="utf-8") if text.is_file() else None,
                run_folder=folder,
                mark=new_mark(),
                host_env=host_env,
                grace_s=SETTLE_S,
            )
            # The tests ran the code of the arm, so look before the verdict counts.
            touched = journal.restore()
            problem = guard.problem()
            if problem is not None:
                journal.append("invalid", reason=problem, utc=utc_now())
                break
            if found.verdict is None:
                continue
            place = fresh_evidence(out, name)
            (place / "grader-stdout").write_bytes(found.stdout)
            (place / "grader-stderr").write_bytes(found.stderr)
            incidents = readable([*left, *([TOUCHED] if touched else []), *found.incidents])
            left = []
            write_incidents(place, incidents)
            outcome = "crashed" if touched else "failed" if old.over_budget else found.verdict
            data = encode_named("ArenaAttempt", old.record)
            assert isinstance(data, dict)
            record = decode(ArenaAttempt, {**data, "outcome": outcome})
            journal.append(
                "grade",
                attempt=number,
                verdict=found.verdict,
                incidents=incidents,
                judge_sha256=guard.code_sha256,
                python_sha256=guard.python_sha256,
                evidence=name,
                evidence_sha256=tree_digest(place),
                utc=utc_now(),
                result=replace(old, record=record, ungraded=False).as_json(),
            )
            done += 1
        close_run_folder(folder)
        after: State = read_state(journal.lines[1:], cells)
        return write_report(out, journal, after, done, len(cells))
