"""Command line of the experiments.

    python -m harness_experiments run e1            one experiment
    python -m harness_experiments run all           all of them
    python -m harness_experiments run e1 --quick    one task, once: only whether it works
    python -m harness_experiments run e1 --model M --max-cost 5     with a model of yours
    python -m harness_experiments report            writes the report of the stored results
    python -m harness_experiments report --from F   stores the results in F, and writes the report
    python -m harness_experiments report --check    runs nothing, and compares the report

Without `--model` everything runs on played answers: no model is asked, nothing is paid and nothing
leaves this computer. With it the model that you have set up under this name does the tasks. That
needs a budget: `--max-cost` in dollars for a model that costs money, and `--max-tokens` with
`--max-minutes` for one on this computer. It says first how much it can be at most, and begins only
after a yes at a terminal. It stops before the budget is used up.

The value of `run` is one line of JSON on the standard output, and what is going on stands on the
standard error.

Exit codes: 0 when every experiment ran to its end, whatever its verdict is; 1 when the report is
not the one of the stored results; 2 when an experiment was refused or broke off; 130 when it was
stopped. The same command with the same `--out` goes on with a stopped one.
"""

from __future__ import annotations

import argparse
import json
import math
import signal
import subprocess
import sys
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from types import FrameType
from typing import Any

from harness_eval.arena.errors import ArenaError
from harness_eval.report.errors import ReportError
from harness_eval.stats import StatsError
from harness_protocol.client.errors import KernelError

from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from harness_experiments.live import Budget, Wish
from harness_experiments.report import Shelf, check_report, store, write_report
from harness_experiments.result import STATUS
from harness_experiments.run import HERE, Bench, run_experiment
from harness_experiments.settings import experiments_in, load_experiment
from harness_experiments.summary import plain

DONE, DIFFERS, REFUSED, INTERRUPTED = 0, 1, 2, 130
ALL = "all"
# These judge the time that something takes, so nothing else of ours runs beside them.
ALONE = frozenset({"e5"})


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_experiments")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run one experiment or all of them")
    run.add_argument("name", help="e1, e2, … or all")
    run.add_argument("--out", type=Path, help="folder of the results (default: a new one)")
    run.add_argument("--quick", action="store_true", help="one task, once")
    run.add_argument("--here", type=Path, default=HERE, help="folder of the experiments")
    run.add_argument("--model", help="PROVIDER/MODEL of yours does the tasks (default: played)")
    run.add_argument("--small", help="the small one beside it, for an experiment about two models")
    run.add_argument("--max-cost", type=_amount, help="the most dollars for all of it")
    run.add_argument("--max-tokens", type=_whole, help="the most tokens for all of it")
    run.add_argument("--max-minutes", type=_amount, help="the most minutes of work for all of it")
    report = commands.add_parser("report", help="the report of stored results")
    report.add_argument(
        "--from", dest="source", type=Path, help="folder of a run of all, to store it"
    )
    report.add_argument("--check", action="store_true", help="run nothing, compare only")
    report.add_argument("--into", type=Path, help="another folder for the report and its results")
    return parser


def _amount(text: str) -> float:
    try:
        value = float(text)
    except ValueError:
        value = 0.0
    if not math.isfinite(value) or value <= 0:
        raise argparse.ArgumentTypeError(f"a budget is a number above 0, and not {text!r}")
    return value


def _whole(text: str) -> int:
    value = _amount(text)
    if value != int(value):
        raise argparse.ArgumentTypeError(f"tokens are a whole number, and not {text!r}")
    return int(value)


def _wish(args: argparse.Namespace) -> Wish | None:
    budget = Budget(args.max_cost, args.max_tokens, args.max_minutes)
    if args.model is None:
        if args.small is not None or not budget.is_empty:
            raise ExperimentError(
                "ERR_EXPERIMENT_MODEL",
                "a budget and --small belong to a model of yours: name it with --model. Without "
                "one the models are played, and nothing is paid",
            )
        return None
    if args.name == ALL:
        raise ExperimentError(
            "ERR_EXPERIMENT_MODEL", "a model of yours does one experiment at a time: name it"
        )
    return Wish(args.model, args.small, budget)


def _tell(text: str) -> None:
    sys.stderr.write(f"experiments: {text}\n")
    sys.stderr.flush()


def _run(args: argparse.Namespace) -> int:
    here, wish = args.here.resolve(), _wish(args)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out = (args.out or ROOT / ".cache" / "experiments" / stamp).resolve()
    names = experiments_in(here) if args.name == ALL else [args.name]
    if not names:
        raise ExperimentError("ERR_EXPERIMENT_UNKNOWN", "there is no experiment")
    # Everything that can be wrong with one of them is said before the first one begins.
    experiments = {name: load_experiment(here, name) for name in names}
    _tell(f"the results are kept in {out}; if this stops, --out with this folder goes on")
    if args.name != ALL:
        experiment = experiments[args.name]
        done = run_experiment(experiment, Bench(out / experiment.id, _tell, args.quick, wish))
        return _say({"status": done.status, "out": str(out), "experiments": [plain(done)]})
    together = [name for name in names if name not in ALONE]
    found: dict[str, Any] = {}
    for group in (together, *([name] for name in names if name in ALONE)):
        found |= _side_by_side(group, args, here, out)
    return _say({"status": STATUS, "out": str(out), "experiments": [found[name] for name in names]})


def _say(value: dict[str, Any]) -> int:
    sys.stdout.write(json.dumps(value, ensure_ascii=False, allow_nan=False) + "\n")
    return DONE


def _side_by_side(
    names: Sequence[str], args: argparse.Namespace, here: Path, out: Path
) -> dict[str, Any]:
    """Each one is a program of its own. When one of them fails, the others end what they do."""
    started = {
        name: subprocess.Popen(_command(name, args, here, out), stdout=subprocess.PIPE)
        for name in names
    }
    found: dict[str, Any] = {}
    failed: list[str] = []
    try:
        for name, program in started.items():
            said, _ = program.communicate()
            if program.returncode == DONE:
                found[name] = json.loads(said)["experiments"][0]
            else:
                failed.append(name)
    finally:
        # Only after Ctrl-C or an error of this program is one of them still at work.
        for program in started.values():
            if program.poll() is None:
                program.send_signal(signal.SIGINT)
        for program in started.values():
            program.wait()
    if failed:
        raise ExperimentError("ERR_EXPERIMENT_FAILED", f"broke off: {', '.join(failed)}")
    return found


def _command(name: str, args: argparse.Namespace, here: Path, out: Path) -> list[str]:
    command = [sys.executable, "-m", "harness_experiments", "run", name]
    command += ["--out", str(out), "--here", str(here)]
    return [*command, "--quick"] if args.quick else command


def _report(args: argparse.Namespace) -> int:
    shelf = Shelf() if args.into is None else Shelf.below(args.into.resolve())
    if args.check:
        differs = check_report(shelf)
        if differs is not None:
            _tell(f"ERR_EXPERIMENT_REPORT: {differs}")
        return DONE if differs is None else DIFFERS
    if args.source is not None:
        store(args.source.resolve(), shelf)
    _tell(f"written: {write_report(shelf)}")
    return DONE


class Stop:
    """The Arena ends its attempt and closes its journal at Ctrl-C, and a stop from outside is the
    same. Both can come at once: only the first one counts, so that it can end what it began."""

    def __init__(self) -> None:
        self.came = False

    def __call__(self, _signal: int, _frame: FrameType | None) -> None:
        if not self.came:
            self.came = True
            raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    stop = Stop()
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, stop)
    try:
        return _run(args) if args.command == "run" else _report(args)
    except (ExperimentError, ArenaError, ReportError, StatsError) as error:
        _tell(str(error))
    except KernelError as error:
        _tell(f"{error.code}: {error.message}")
    except OSError as error:
        _tell(f"ERR_EXPERIMENT_FILE: {error}")
    except KeyboardInterrupt:
        _tell("ERR_INTERRUPTED: stopped; --out with the same folder goes on")
        return INTERRUPTED
    return REFUSED


if __name__ == "__main__":
    raise SystemExit(main())
