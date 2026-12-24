"""Command line of the reports.

    python -m harness_eval.report baseline --out docs/BENCHMARKS.md
    python -m harness_eval.report baseline --out docs/BENCHMARKS.md --check
    python -m harness_eval.report compare RUN:ARM RUN:ARM

The first one runs the arena on both open suites with the scripted arms, stores the attempts in the
repository and writes the report. The second one runs nothing: it computes the report again from the
stored attempts and compares. The third one puts two arms of finished runs side by side as one JSON
value, without a verdict.

Exit codes: 0 when the report is written, or is the same; 1 when it is not the one that the stored
attempts give, or when it shows that a tool is broken; 2 when there is no report; 130 after Ctrl-C.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.guard import code_digest
from harness_eval.arena.journal import write_atomically
from harness_eval.arena.task import suite_digest
from harness_eval.report.arms import arms_digest
from harness_eval.report.compare import compare_arms
from harness_eval.report.errors import ReportError
from harness_eval.report.recorded import FOLDER, Record, load, record_digest, save
from harness_eval.report.runs import ARMS_FOLDER, Bench, make_record
from harness_eval.report.text import render, wrong_verdicts
from harness_eval.stats import StatsError

DONE, DIFFERS, NO_REPORT, INTERRUPTED = 0, 1, 2, 130


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_eval.report")
    commands = parser.add_subparsers(dest="command", required=True)
    baseline = commands.add_parser("baseline", help="the measuring tools on scripted arms")
    baseline.add_argument("--out", type=Path, required=True, help="the report (Markdown)")
    baseline.add_argument("--check", action="store_true", help="run nothing, compare only")
    baseline.add_argument("--root", type=Path, default=Path(), help="the repository")
    baseline.add_argument(
        "--runs",
        type=Path,
        default=None,
        help="folder of the runs; the one of a stopped run goes on (default: a new one)",
    )
    compare = commands.add_parser("compare", help="two arms of finished runs side by side")
    compare.add_argument("arms", nargs=2, metavar="RUN[:ARM]", help="the folder of a run")
    compare.add_argument("--suite", type=Path, help="its tasks (default: found below evals/)")
    compare.add_argument("--root", type=Path, default=Path(), help="the repository")
    return parser


def _tell(text: str) -> None:
    sys.stderr.write(f"report: {text}\n")
    sys.stderr.flush()


def _write(out: Path, root: Path, runs: Path) -> int:
    _tell(f"the runs are made in {runs}; if this stops, --runs with this folder goes on")
    record = make_record(Bench(root, runs, _tell))
    save(record, root / FOLDER)
    write_atomically(out, render(record, record_digest(root / FOLDER)))
    _tell(f"written: {out}")
    return _judged(record)


def _check(out: Path, root: Path) -> int:
    record = load(root / FOLDER)
    for text in _outdated(root, record):
        _tell(f"note: {text}")
    if render(record, record_digest(root / FOLDER)) != out.read_text(encoding="utf-8"):
        _tell(f"ERR_REPORT_DIFFERS: {out} is not the report of the stored attempts")
        return DIFFERS
    return _judged(record)


def _judged(record: Record) -> int:
    wrong = wrong_verdicts(record.result)
    for text in wrong:
        _tell(f"ERR_REPORT_TOOLS: a verdict contradicts a known truth: {text}")
    return DIFFERS if wrong else DONE


def _outdated(root: Path, record: Record) -> list[str]:
    """What changed in the repository since the runs. The report stays true, because it names what
    it is about, but it says nothing about the new state."""
    changed = [
        f"evals/{name}"
        for name, suite in record.suites.items()
        if suite_digest(root / "evals" / name) != suite.sha256
    ]
    if arms_digest(root / ARMS_FOLDER) != record.arms_sha256:
        changed.append(f"the scripts in {ARMS_FOLDER}")
    if code_digest() != record.runs[0].judge_sha256:
        changed.append("the code of the runner, the graders and the statistics")
    return [f"{what} changed since the runs of this report" for what in changed]


def _baseline(args: argparse.Namespace) -> int:
    root, out = args.root.resolve(), args.out.resolve()
    if args.check:
        return _check(out, root)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    runs = args.runs or root / ".cache" / "arena" / f"baseline-{stamp}"
    return _write(out, root, runs.resolve())


def _compare(args: argparse.Namespace) -> int:
    first, second = args.arms
    result = compare_arms(first, second, args.root.resolve(), args.suite)
    sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False) + "\n")
    return DONE


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return _compare(args) if args.command == "compare" else _baseline(args)
    except (ReportError, ArenaError, StatsError) as error:
        _tell(str(error))
    except OSError as error:
        _tell(f"ERR_REPORT_FILE: {error}")
    except KeyboardInterrupt:
        _tell("ERR_INTERRUPTED: stopped; --runs with the same folder goes on")
        return INTERRUPTED
    return NO_REPORT


if __name__ == "__main__":
    raise SystemExit(main())
