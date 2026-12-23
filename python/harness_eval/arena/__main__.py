"""Command line of the arena.

    python -m harness_eval.arena run --suite DIR --arms-file FILE --out DIR

Exit codes: 0 when the run finished and the report was written; 2 when a refusal stopped it before
anything ran. The refusal code and message are printed on standard error.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

from harness_eval.arena.adapters import load_arms
from harness_eval.arena.runner import (
    DEFAULT_GRACE_S,
    DEFAULT_OUTPUT_LIMIT,
    DEFAULT_SEED,
    RunSettings,
    run_suite,
)
from harness_eval.arena.task import ArenaError, load_suite


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_eval.arena")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run every attempt of a suite; resumable")
    run.add_argument("--suite", type=Path, required=True, help="folder with tasks/")
    run.add_argument("--arms-file", type=Path, required=True, help="JSON list of arms")
    run.add_argument("--arms", default=None, help="comma-separated arm names; default all")
    run.add_argument("--repeat", type=int, default=1, help="repetitions per task and arm")
    run.add_argument("--seed", type=int, default=DEFAULT_SEED, help="seed of the arm order")
    run.add_argument("--out", type=Path, required=True, help="folder of the journal and report")
    run.add_argument(
        "--tmp-base",
        type=Path,
        default=Path(tempfile.gettempdir()) / "harness-arena",
        help="where attempt folders are made",
    )
    run.add_argument("--grace-s", type=float, default=DEFAULT_GRACE_S)
    run.add_argument("--output-limit", type=int, default=DEFAULT_OUTPUT_LIMIT)
    run.add_argument(
        "--allow-live",
        action="append",
        default=[],
        metavar="ARM",
        help="allow one foreign arm to start its program (needs a permitted route)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        suite = load_suite(args.suite.resolve())
        arms = load_arms(args.arms_file)
        if args.arms is not None:
            wanted = [name for name in args.arms.split(",") if name]
            known = {arm.name for arm in arms}
            missing = [name for name in wanted if name not in known]
            if missing or not wanted:
                raise ArenaError("ERR_ARM_UNKNOWN", f"unknown arm: {missing or 'none given'}")
            arms = [arm for arm in arms if arm.name in wanted]
        summary = run_suite(
            suite,
            arms,
            out=args.out,
            settings=RunSettings(
                seed=args.seed,
                repeat=args.repeat,
                grace_s=args.grace_s,
                output_limit=args.output_limit,
            ),
            allow_live=frozenset(args.allow_live),
            watch=(suite.root, args.out),
            tmp_base=args.tmp_base,
            host_env=dict(os.environ),
        )
    except ArenaError as error:
        sys.stderr.write(f"{error.code}: {error.message}\n")
        return 2
    sys.stdout.write(
        json.dumps(
            {
                "attempts_run": summary.attempts_run,
                "attempts_total": summary.attempts_total,
                "report": str(summary.report),
            },
            ensure_ascii=False,
        )
        + "\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
