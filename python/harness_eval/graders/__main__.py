"""Command line of the graders. Exit codes: 0 pass, 1 fail, 2 could not run (never a pass)."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from harness_eval.graders.frozen import CONFIRM, FrozenError, freeze, verify_frozen
from harness_eval.graders.grading import grade
from harness_eval.graders.model import ERROR, FAIL, PASS
from harness_eval.graders.receipt import receipt_of
from harness_eval.graders.selftest import self_test
from harness_eval.graders.spec import TaskSpecError, discover_tasks, load_task


def _grade(args: argparse.Namespace) -> int:
    task, workspace = args.task or args.task_dir, args.workspace or args.workspace_dir
    is_double = (args.task or args.workspace) and (args.task_dir or args.workspace_dir)
    if not task or not workspace or is_double:
        args.parser.error("give the task and the workspace: --task DIR --workspace DIR")
    transcript = Path(args.transcript).read_text(encoding="utf-8") if args.transcript else None
    result = grade(Path(task), Path(workspace), transcript)
    print(json.dumps(receipt_of(result).model_dump(mode="json"), ensure_ascii=False, indent=2))
    return {PASS: 0, FAIL: 1, ERROR: 2}[result.verdict]


def _self_test(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    splits = tuple(args.split) if args.split else ("dev", "frozen")
    tasks = [load_task(folder) for folder in discover_tasks(root, splits)]
    if args.task:
        tasks = [task for task in tasks if task.id in set(args.task)]
        if not tasks:
            raise TaskSpecError(f"ERR_TASK_SPEC_MISSING: no task named {args.task}")
    trials = self_test(tasks, workers=args.workers)
    if args.json:
        print(
            json.dumps(
                [trial.record.model_dump() for trial in trials], ensure_ascii=False, indent=2
            )
        )
    else:
        for trial in trials:
            print(
                f"{'passed' if trial.passed else 'FAILED':<8}{trial.task_id:<36}"
                f"good {trial.trials[0].verdict:<6} "
                f"bad rejected {trial.record.rejected_bad}/{trial.record.known_bad_cases}"
            )
    return 0 if all(trial.passed for trial in trials) else 1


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
    test_cmd = sub.add_parser(
        "self-test", help="judge every grader with its good and bad answers", allow_abbrev=False
    )
    test_cmd.add_argument("--root", default=".")
    test_cmd.add_argument("--split", action="append", choices=["dev", "frozen"])
    test_cmd.add_argument("--task", action="append")
    test_cmd.add_argument("--workers", type=int, default=8)
    test_cmd.add_argument("--json", action="store_true")
    test_cmd.set_defaults(run=_self_test)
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
