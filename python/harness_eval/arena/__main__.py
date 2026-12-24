"""Command line of the arena.

    python -m harness_eval.arena run --suite DIR --arms-file FILE --out DIR
    python -m harness_eval.arena regrade --suite DIR --out DIR

Exit codes: 0 when every attempt was made and the report is valid; 1 when attempts were made and
the report is not valid, or the run stopped before its end; 2 when the run was refused and nothing
was started; 130 after Ctrl-C, SIGTERM or SIGHUP. The code and the message are on standard error,
and before the first attempt the wall that will stand around the judged code.
After 1 and 130 the same command goes on where the run stopped, unless the report calls it invalid.

`--stop-when-stdin-closes` is for a program that starts the arena and holds the other end of a pipe.
When that program is gone, however it died, the arena ends as after SIGTERM and takes the arm along.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import tempfile
import threading
from pathlib import Path
from types import FrameType
from typing import NoReturn

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.limits import load_limits, with_limits
from harness_eval.arena.plan import (
    CACHE_STATES,
    DEFAULT_GRACE_S,
    DEFAULT_OUTPUT_LIMIT,
    DEFAULT_SEED,
    PURPOSES,
    RunLabels,
    RunSettings,
)
from harness_eval.arena.regrade import regrade
from harness_eval.arena.runner import RunStoppedError, RunSummary, run_suite
from harness_eval.arena.task import load_suite
from harness_eval.usage import UsageError, load_prices

VALID, NOT_VALID, REFUSED, INTERRUPTED = 0, 1, 2, 130
FROM_PIPE = "--arguments-from-pipe"
# Less than any pipe holds, so the write below cannot block.
MAX_HIDDEN = 8000


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_eval.arena")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run every attempt of a suite; resumable")
    again = commands.add_parser("regrade", help="grade attempts whose grader could not run")
    for command in (run, again):
        command.add_argument("--suite", type=Path, required=True, help="folder with tasks/")
        command.add_argument("--out", type=Path, required=True, help="folder of the results")
        command.add_argument("--stop-when-stdin-closes", action="store_true")
    run.add_argument("--arms-file", type=Path, required=True, help="JSON list of arms")
    run.add_argument("--arms", default=None, help="comma-separated arm names; default all")
    run.add_argument("--repeat", type=int, default=1, help="repetitions per task and arm")
    run.add_argument("--seed", type=int, default=DEFAULT_SEED, help="seed of the arm order")
    run.add_argument(
        "--tmp-base",
        type=Path,
        default=Path(tempfile.gettempdir()) / "harness-arena",
        help="where attempt folders are made; outside the repository of the suite",
    )
    run.add_argument("--grace-s", type=float, default=DEFAULT_GRACE_S)
    run.add_argument("--output-limit", type=int, default=DEFAULT_OUTPUT_LIMIT)
    run.add_argument("--prices", type=Path, default=None, help="dated price table (JSON)")
    run.add_argument("--limits", type=Path, default=None, help="tighter limits by task (JSON)")
    run.add_argument("--purpose", choices=PURPOSES, default="baseline")
    run.add_argument("--cache-state", choices=CACHE_STATES, default="unknown")
    run.add_argument("--experiment-id", default=None)
    run.add_argument("--suite-id", default=None, help="default: the name of the suite folder")
    run.add_argument(
        "--allow-live",
        action="append",
        default=[],
        metavar="ARM",
        help="allow one foreign arm to start its program (needs a permitted route)",
    )
    return parser


def _chosen(arms: list[Arm], names: str | None) -> list[Arm]:
    if names is None:
        return arms
    wanted = [name for name in names.split(",") if name]
    known = {arm.name for arm in arms}
    missing = [name for name in wanted if name not in known]
    if missing or not wanted:
        raise ArenaError("ERR_ARM_UNKNOWN", f"unknown arm: {', '.join(missing) or 'none given'}")
    return [arm for arm in arms if arm.name in wanted]


def _run(args: argparse.Namespace) -> RunSummary:
    suite = load_suite(args.suite)
    if args.limits is not None:
        suite = with_limits(suite, load_limits(args.limits))
    return run_suite(
        suite,
        _chosen(load_arms(args.arms_file), args.arms),
        out=args.out,
        settings=RunSettings(args.seed, args.repeat, args.grace_s, args.output_limit),
        labels=RunLabels(
            args.suite_id or suite.root.name, args.purpose, args.experiment_id, args.cache_state
        ),
        prices=load_prices(args.prices) if args.prices is not None else None,
        allow_live=frozenset(args.allow_live),
        tmp_base=args.tmp_base,
        host_env=dict(os.environ),
        tell=_tell,
    )


def _tell(text: str) -> None:
    sys.stderr.write(f"arena: {text}\n")
    sys.stderr.flush()


def _stop(number: int, frame: FrameType | None) -> NoReturn:
    """End like Ctrl-C does: the arm is stopped and its attempt is closed on the way out."""
    raise KeyboardInterrupt


def _stop_with_the_other_end() -> None:
    while os.read(0, 4096):
        pass
    os.kill(os.getpid(), signal.SIGTERM)


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    for number in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, _stop)
    if args.stop_when_stdin_closes:
        threading.Thread(target=_stop_with_the_other_end, daemon=True).start()
    try:
        if args.command == "run":
            summary = _run(args)
        else:
            summary = regrade(load_suite(args.suite), args.out, dict(os.environ))
    except RunStoppedError as error:
        sys.stderr.write(f"{error.code}: {error.message}\n")
        return NOT_VALID
    except (ArenaError, UsageError) as error:
        sys.stderr.write(f"{error.code}: {error.message}\n")
        return REFUSED
    except OSError as error:
        sys.stderr.write(f"ERR_RUN_STOPPED: {error}; run the same command again to go on\n")
        return NOT_VALID
    except KeyboardInterrupt:
        sys.stderr.write("ERR_INTERRUPTED: stopped; run the same command again to go on\n")
        return INTERRUPTED
    result = {
        "attempts_run": summary.attempts_run,
        "attempts_total": summary.attempts_total,
        "valid": summary.valid,
        "report": str(summary.report),
        "journal": summary.journal,
        "warnings": summary.warnings,
    }
    for text in summary.warnings:
        _tell(text)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return VALID if summary.valid else NOT_VALID


def _arguments() -> list[str]:
    """The arguments of this program, taken out of the list of processes.

    Any program of this user can read the arguments of a running one, and an arm could learn from
    them where the tasks and their answers are. So the program starts itself again and gets its
    arguments through a pipe. A program that started this one, such as `uv run`, still shows them.
    """
    given = sys.argv[1:]
    if given[:1] == [FROM_PIPE]:
        with os.fdopen(int(given[1]), "r", encoding="utf-8") as pipe:
            hidden: list[str] = json.load(pipe)
        return hidden
    raw = json.dumps(given).encode("utf-8")
    if len(raw) > MAX_HIDDEN:
        return given
    reader, writer = os.pipe()
    os.write(writer, raw)
    os.close(writer)
    os.set_inheritable(reader, True)
    command = [sys.executable, "-m", "harness_eval.arena", FROM_PIPE, str(reader)]
    os.execv(sys.executable, command)


if __name__ == "__main__":
    raise SystemExit(main(_arguments()))
