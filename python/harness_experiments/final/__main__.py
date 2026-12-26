"""Command line of the final Arena report.

    python -m harness_experiments.final build             rebuilds docs/FINAL-REPORT.md
    python -m harness_experiments.final check             runs nothing; compares the page
    python -m harness_experiments.final check --complete  also fails while anything is missing
    python -m harness_experiments.final live ...          dry run with real models; starts nothing

`check` says everything that is wrong: a page that is not the one of the stored files, a number of
the README that its source does not have, and a scenario whose tests did not pass in the last full
check.

Exit codes: 0 when the page is written or everything is right; 1 when `check` has found something;
2 when the data cannot be read or a refusal stops the command; 130 when it was stopped. Nothing is
started, nothing is paid and nothing leaves this computer.
"""

from __future__ import annotations

import argparse
import signal
import sys
from datetime import UTC, datetime
from pathlib import Path
from types import FrameType

from harness_eval.arena.errors import ArenaError
from harness_eval.report.errors import ReportError

from harness_experiments.final.build import PAGE, text_of, without_mark, write_page
from harness_experiments.final.errors import FinalError
from harness_experiments.final.inputs import read_inputs
from harness_experiments.final.live import Options, plan
from harness_experiments.final.proofs import LAST_CHECK, not_seen
from harness_experiments.final.sources import wrong_numbers
from harness_experiments.kernel import ROOT

DONE, DIFFERS, REFUSED, INTERRUPTED = 0, 1, 2, 130


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_experiments.final")
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("build", help="rebuild the page from the stored files")
    build.add_argument("--root", type=Path, default=ROOT, help="the checkout")
    build.add_argument("--out", type=Path, help="the page (default: docs/FINAL-REPORT.md)")
    build.add_argument("--now", type=_moment, help="the time of the page, ISO 8601 in UTC")
    check = commands.add_parser("check", help="compare the page with the stored files")
    check.add_argument("--root", type=Path, default=ROOT, help="the checkout")
    check.add_argument("--out", type=Path, help="the page (default: docs/FINAL-REPORT.md)")
    check.add_argument("--complete", action="store_true", help="fail while anything is missing")
    check.add_argument(
        "--last-check", type=Path, help=f"the last full check (default: {LAST_CHECK})"
    )
    live = commands.add_parser(
        "live", help="dry run of the comparison with real models; starts nothing"
    )
    live.add_argument("--arms", type=Path, help="the arms file, as the Arena reads it")
    live.add_argument("--suite", type=Path, help="the suite of tasks, for example evals/dev")
    live.add_argument("--prices", type=Path, help="a dated price table (JSON)")
    live.add_argument(
        "--budget-usd", type=float, help="the most money the run may cost, in dollars"
    )
    live.add_argument("--repetitions", type=int, help="attempts for each task and arm")
    live.add_argument("--out", type=Path, help="a folder outside the checkout for the results")
    live.add_argument("--allow-live", action="append", default=[], help="an arm of another agent")
    live.add_argument("--limits", type=Path, help="tighter limits, as the Arena reads them")
    live.add_argument("--seed", type=int, default=1, help="the seed of the order of the arms")
    live.add_argument("--yes", action="store_true", help="the owner's last yes: print the command")
    return parser


def _moment(text: str) -> datetime:
    try:
        value = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"not a time: {text}") from error
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


def _tell(text: str) -> None:
    sys.stderr.write(f"final: {text}\n")
    sys.stderr.flush()


def _build(args: argparse.Namespace) -> int:
    root = args.root.resolve()
    out = (args.out or root / PAGE).resolve()
    now = args.now or datetime.now(UTC)
    write_page(root, out, now)
    _tell(f"written: {out}")
    return DONE


def _live(args: argparse.Namespace) -> int:
    given = {
        "--arms": args.arms,
        "--suite": args.suite,
        "--prices": args.prices,
        "--budget-usd": args.budget_usd,
        "--repetitions": args.repetitions,
        "--out": args.out,
    }
    missing = [name for name, value in given.items() if value is None]
    if missing:
        raise FinalError("ERR_LIVE_OPTION_MISSING", "the owner must give " + ", ".join(missing))
    options = Options(
        arms=args.arms,
        suite=args.suite,
        prices=args.prices,
        budget_usd=args.budget_usd,
        repetitions=args.repetitions,
        out=args.out,
        allow_live=frozenset(args.allow_live),
        limits=args.limits,
        seed=args.seed,
        yes=args.yes,
    )
    found = plan(options)
    for step in found.steps:
        sys.stdout.write(step + "\n")
    if found.command is None:
        _tell("ERR_LIVE_NOT_CONFIRMED: nothing is started; the command comes with --yes")
        return REFUSED
    sys.stdout.write(found.command + "\n")
    return DONE


def _check(args: argparse.Namespace) -> int:
    root = args.root.resolve()
    out = (args.out or root / PAGE).resolve()
    inputs = read_inputs(root)
    wrong: list[str] = []
    text = text_of(inputs, datetime.now(UTC))
    if not out.is_file() or without_mark(out.read_text(encoding="utf-8")) != without_mark(text):
        wrong.append(f"ERR_FINAL_DIFFERS: {out} is not the page of the stored files")
    wrong += [f"ERR_FINAL_NUMBER: {found}" for found in wrong_numbers(root)]
    last = args.last_check or root / LAST_CHECK
    unseen = not_seen(last, inputs.registry.scenarios)
    if unseen is None:
        note = f"no full check is stored at {last}, so nobody has seen the tests of the scenarios"
        if args.complete:
            wrong.append(f"ERR_FINAL_PROOF: {note}")
        else:
            _tell(note)
    else:
        wrong += [
            f"ERR_FINAL_PROOF: not passed in the last full check: {found}" for found in unseen
        ]
    if args.complete and (missing := inputs.registry.missing(root)):
        wrong.append(f"ERR_FINAL_INCOMPLETE: not run yet: {', '.join(missing)}")
    for line in wrong:
        _tell(line)
    return DIFFERS if wrong else DONE


class _Stop:
    """A stop from outside ends the command once, with the same code as Ctrl-C."""

    def __init__(self) -> None:
        self.came = False

    def __call__(self, _signal: int, _frame: FrameType | None) -> None:
        if not self.came:
            self.came = True
            raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    stop = _Stop()
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, stop)
    try:
        if args.command == "build":
            return _build(args)
        if args.command == "live":
            return _live(args)
        return _check(args)
    except FinalError as error:
        _tell(f"{error.code}: {error.message}")
    except (ArenaError, ReportError) as error:
        _tell(str(error))
    except OSError as error:
        _tell(f"ERR_FINAL_FILE: {error}")
    except KeyboardInterrupt:
        _tell("ERR_INTERRUPTED: stopped; the page was not written")
        return INTERRUPTED
    return REFUSED


if __name__ == "__main__":
    raise SystemExit(main())
