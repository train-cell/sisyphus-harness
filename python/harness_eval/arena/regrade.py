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
from harness_eval.arena.draft import FAULTS
from harness_eval.arena.errors import ArenaError, told
from harness_eval.arena.evidence import (
    TRANSCRIPT,
    WORKSPACE,
    evidence_folder,
    fresh_evidence,
    readable,
    tree_digest,
    write_incidents,
)
from harness_eval.arena.grade import Grade, grade
from harness_eval.arena.guard import Guard
from harness_eval.arena.isolate import check_layout, new_mark
from harness_eval.arena.journal import Journal, locked
from harness_eval.arena.leftovers import stop_left_in
from harness_eval.arena.record import utc_now
from harness_eval.arena.resume import CellKey, State, check_evidence, read_state
from harness_eval.arena.runner import RunSummary, place_of, write_report
from harness_eval.arena.surroundings import Surroundings
from harness_eval.arena.task import Suite


def _planned(header: Mapping[str, object], suite: Suite) -> set[CellKey]:
    same = header["identity"]
    assert isinstance(same, dict)
    if same["suite_sha256"] != suite.digest:
        raise ArenaError("ERR_RUN_MISMATCH", "this folder holds a run of another suite")
    repeat = range(same["settings"]["repeat"])
    return {(t.spec.id, turn, arm) for t in suite.tasks for turn in repeat for arm in same["arms"]}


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
        place = place_of(journal)
        check_layout(suite.root, out, place.base)
        left = stop_left_in(place, SETTLE_S)
        guard = Guard(suite)
        around = Surroundings(out, journal, guard)
        still: list[str] = []
        done = 0
        for number, old in sorted(state.attempts.items()):
            if not old.ungraded:
                continue
            kept = evidence_folder(out, str(number))
            text = kept / TRANSCRIPT
            name, mark = f"{number}-grade-1", new_mark()
            run_folder = place.open()
            before = around.before(run_folder, name)
            try:
                found = grade(
                    tasks[old.record.task_id],
                    kept / WORKSPACE,
                    text.read_text(encoding="utf-8") if text.is_file() else None,
                    run_folder=run_folder,
                    mark=mark,
                    host_env=host_env,
                    grace_s=SETTLE_S,
                )
            except FAULTS as error:
                found = Grade(None, (f"ERR_GRADER: {told(error)}",))
            # The tests ran the code of the arm, so look before the verdict counts.
            changes = around.changes(before, run_folder, [mark], name)
            if changes.broken:
                journal.append("invalid", reason=changes.broken[0], utc=utc_now())
                break
            if found.verdict is None:
                why = "; ".join([*changes.outside, *found.incidents])
                still.append(f"attempt {number} has no verdict again: {why}")
                continue
            evidence = fresh_evidence(out, name)
            (evidence / "grader-stdout").write_bytes(found.stdout)
            (evidence / "grader-stderr").write_bytes(found.stderr)
            incidents = readable([*left, *changes.outside, *found.incidents])
            left = []
            write_incidents(evidence, incidents)
            outcome = (
                "crashed" if changes.outside else "failed" if old.over_budget else found.verdict
            )
            data = encode_named("ArenaAttempt", old.record)
            assert isinstance(data, dict)
            changed = {"outcome": outcome, "isolation": found.isolation}
            record = decode(ArenaAttempt, {**data, **changed})
            journal.append(
                "grade",
                attempt=number,
                verdict=found.verdict,
                incidents=incidents,
                judge_sha256=guard.code_sha256,
                python_sha256=guard.python_sha256,
                evidence=name,
                evidence_sha256=tree_digest(evidence),
                utc=utc_now(),
                result=replace(old, record=record, ungraded=False).as_json(),
            )
            done += 1
        place.close()
        after: State = read_state(journal.lines[1:], cells)
        summary = write_report(out, journal, after, done, len(cells))
        return replace(summary, warnings=(*summary.warnings, *readable(still)))
