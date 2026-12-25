"""Command line of the graders. Exit codes: 0 pass, 1 fail, 2 could not run (never a pass)."""

from __future__ import annotations

import argparse
import dataclasses
import json
import logging
import sys
import warnings
from pathlib import Path

from harness_eval.graders import mutants
from harness_eval.graders.frozen import CONFIRM, FrozenError, freeze, verify_frozen
from harness_eval.graders.grading import WORK_BEGINS, grade
from harness_eval.graders.model import ERROR, FAIL, PASS, TaskSpec
from harness_eval.graders.receipt import receipt_of
from harness_eval.graders.sandbox import NONE
from harness_eval.graders.selftest import report, self_test
from harness_eval.graders.spec import TaskSpecError, discover_tasks, load_task

NO_WALL = "no sandbox works on this machine, so judged code could read the right values of its task"


def _work_begins() -> None:
    """From here on Python would also print a warning for each odd line of the work, and the caller
    stops a grader that says too much."""
    print(WORK_BEGINS, file=sys.stderr, flush=True)
    warnings.simplefilter("ignore")


def _grade(args: argparse.Namespace) -> int:
    task, workspace = args.task or args.task_dir, args.workspace or args.workspace_dir
    is_double = (args.task or args.workspace) and args.task_dir
    if not task or not workspace or is_double:
        args.parser.error("give the task and the workspace: --task DIR --workspace DIR")
    # What the arm said is judged as it is: bytes that are no text are no reason to stop.
    said = Path(args.transcript).read_bytes() if args.transcript else None
    transcript = None if said is None else said.decode("utf-8", errors="replace")
    result = grade(Path(task), Path(workspace), transcript, _work_begins)
    print(json.dumps(receipt_of(result).model_dump(mode="json"), ensure_ascii=False, indent=2))
    return {PASS: 0, FAIL: 1, ERROR: 2}[result.verdict]


def _chosen(args: argparse.Namespace) -> list[TaskSpec]:
    root = Path(args.root).resolve()
    splits = tuple(args.split) if args.split else ("dev", "frozen")
    folders = discover_tasks(root, splits)
    if args.task:
        folders = [folder for folder in folders if folder.name in set(args.task)]
        if not folders:
            raise TaskSpecError(f"ERR_TASK_SPEC_MISSING: no task named {args.task}")
    return [load_task(folder) for folder in folders]


def _mutants(args: argparse.Namespace) -> int:
    found = mutants.mutants_of(_chosen(args), workers=args.workers)
    if args.json:
        shown = [{**dataclasses.asdict(item), "passed": item.passed} for item in found]
        print(json.dumps(shown, ensure_ascii=False, indent=2))
    else:
        for item in found:
            print(mutants.report(item))
    return _exit_code([item.passed for item in found], [item.could_not_run for item in found])


def _exit_code(passed: list[bool], could_not_run: list[tuple[str, ...]]) -> int:
    reasons = dict.fromkeys(reason for item in could_not_run for reason in item)
    if reasons:
        print("graders: could not run: " + "\n  ".join(reasons), file=sys.stderr)
        return 2
    return 0 if all(passed) else 1


def _self_test(args: argparse.Namespace) -> int:
    tasks = _chosen(args)
    trials = self_test(tasks, workers=args.workers)
    if args.json:
        print(
            json.dumps(
                [trial.record.model_dump() for trial in trials], ensure_ascii=False, indent=2
            )
        )
    else:
        for trial in trials:
            print(report(trial))
    if any(item.isolation == NONE for trial in trials for item in trial.trials):
        print(f"graders: {NO_WALL}", file=sys.stderr)
    return _exit_code([item.passed for item in trials], [item.could_not_run for item in trials])


def _verify(args: argparse.Namespace) -> int:
    problems = verify_frozen(Path(args.root).resolve())
    for problem in problems:
        print(problem, file=sys.stderr)
    print(f"verify-frozen: {len(problems)} problem(s)")
    return 1 if problems else 0


def _freeze(args: argparse.Namespace) -> int:
    freeze(Path(args.root).resolve(), confirm=args.i_am_changing_the_frozen_suite)
    print("freeze: FROZEN.sha256 written")
    return 0


def build_parser() -> argparse.ArgumentParser:
    # No shortened options: `--i-am` must never stand for the confirmation of `freeze`.
    parser = argparse.ArgumentParser(prog="python -m harness_eval.graders", allow_abbrev=False)
    sub = parser.add_subparsers(dest="command", required=True)
    grade_cmd = sub.add_parser("grade", help="grade a workspace for a task", allow_abbrev=False)
    grade_cmd.add_argument("--task", metavar="DIR", help="the folder of the task")
    grade_cmd.add_argument("--workspace", metavar="DIR", help="the folder that the arm left")
    grade_cmd.add_argument("--transcript", metavar="FILE", help="the final answer text of the arm")
    grade_cmd.add_argument("task_dir", nargs="?", help=argparse.SUPPRESS)
    grade_cmd.add_argument("workspace_dir", nargs="?", help=argparse.SUPPRESS)
    grade_cmd.set_defaults(run=_grade, parser=grade_cmd)
    help_mutants = "change each good answer in one place at a time and list what no case notices"
    for name, run, help_text in (
        ("self-test", _self_test, "judge every grader with its good and bad answers"),
        ("mutants", _mutants, help_mutants),
    ):
        cmd = sub.add_parser(name, help=help_text, allow_abbrev=False)
        cmd.add_argument("--root", default=".")
        cmd.add_argument("--split", action="append", choices=["dev", "frozen"])
        cmd.add_argument("--task", action="append", metavar="ID")
        cmd.add_argument("--workers", type=int, default=8)
        cmd.add_argument("--json", action="store_true")
        cmd.set_defaults(run=run)
    verify = sub.add_parser(
        "verify-frozen", help="check evals/frozen against FROZEN.sha256", allow_abbrev=False
    )
    verify.add_argument("--root", default=".")
    verify.set_defaults(run=_verify)
    freeze_cmd = sub.add_parser(
        "freeze", help="write FROZEN.sha256 (a deliberate change only)", allow_abbrev=False
    )
    freeze_cmd.add_argument("--root", default=".")
    freeze_cmd.add_argument(CONFIRM, dest="i_am_changing_the_frozen_suite", action="store_true")
    freeze_cmd.set_defaults(run=_freeze)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return int(args.run(args))
    except (FrozenError, TaskSpecError, OSError, UnicodeError) as error:
        print(f"graders: could not run: {error}", file=sys.stderr)
        return 2
    except Exception:
        # Python ends a crash with 1, and here 1 means a failed answer.
        logging.getLogger("graders").exception("ERR_GRADER_CRASH: could not run")
        return 2


if __name__ == "__main__":
    sys.exit(main())
