"""Command line of suite B of the plan (§11.5): the harness repairs its own program.

    python -m harness_experiments.core run b1     lines that never reach the model
    python -m harness_experiments.core run b2     Greek accents and notes on probation
    python -m harness_experiments.core run b3     what only a person changes
    python -m harness_experiments.core run b4     a repair that harms other work
    python -m harness_experiments.core run g2     a language of code that nobody reads yet
    python -m harness_experiments.core run g2-silent    the same, with a reader that hides mistakes
    python -m harness_experiments.core run all    all of them, beside each other
        --quick     without the comparison: a story ends with the word of the judge
        --out F     the folder of the results. The same one goes on with a stopped run

    python -m harness_experiments.core report --from F     docs/CORE-REPAIRS.md, from such a folder.
                                                           Stories of another day can lie in another
                                                           one: --from F --from G
    python -m harness_experiments.core report --check      whether the page is right

Each case works in a copy of this program that has a mistake in it. This checkout is only read. The
models are played, nothing is paid, and nothing leaves this computer. A whole comparison has about
two thousand attempts, so it takes some hours.

Exit codes: 0 when all ended as the plan wants it, 1 when one did not, 2 when something was refused
or broke off, 130 when it was stopped.
"""

from __future__ import annotations

import argparse
import json
import secrets
import signal
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import write_atomically
from harness_eval.core.errors import CoreError
from harness_evolve.errors import EvolveFailure
from harness_protocol.client.errors import KernelError

from harness_experiments.__main__ import DIFFERS, DONE, INTERRUPTED, REFUSED, Stop
from harness_experiments.core.cases import B3, load_cases
from harness_experiments.core.checkout import around, make_checkout
from harness_experiments.core.page import (
    PROGRAM,
    RESULTS,
    Shelf,
    check_page,
    store,
    write_page,
)
from harness_experiments.core.quality import measured, quality
from harness_experiments.core.repair import Refusals, Repair
from harness_experiments.core.summary import of_refusals, of_repair
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, alone, short_base
from harness_experiments.pilot.learning import Bench, Steps

ALL: Final = "all"


def _tell(text: str) -> None:
    sys.stderr.write(f"suite b: {text}\n")
    sys.stderr.flush()


def _run(args: argparse.Namespace) -> int:
    cases = load_cases()
    names = [args.name]
    if args.name == ALL:
        names = [B3, *(one.id for one in cases.cases)]
    elif args.name != B3:
        cases.named(args.name)
    out = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix="suite-b-")).resolve()
    if out.is_relative_to(ROOT):
        raise ExperimentError("ERR_CORE_PLACE", "the results cannot stand inside the project")
    _tell(f"the results are kept in {out}; if this stops, --out with this folder goes on")
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    started = {name: _start(out, name, args.quick) for name in names}
    try:
        while any(program.poll() is None for program in started.values()):
            time.sleep(0.5)
    finally:
        for program in started.values():
            if program.poll() is None:
                program.send_signal(signal.SIGTERM)
        for program in started.values():
            program.wait()
    failed = [name for name, program in started.items() if program.returncode != DONE]
    if failed:
        raise ExperimentError("ERR_CORE_FAILED", f"broke off: {', '.join(failed)}")
    found = {
        name: json.loads((out / RESULTS / f"{name}.json").read_text("utf-8")) for name in names
    }
    is_right = all(one["ok"] for one in found.values())
    sys.stdout.write(json.dumps({"ok": is_right, "out": str(out), "cases": found}) + "\n")
    return DONE if is_right else DIFFERS


def _start(out: Path, name: str, is_quick: bool) -> subprocess.Popen[bytes]:
    """The story runs out of the copy, so its engine and its kernel have the mistake too."""
    place = out / name / PROGRAM
    ready = out / name / "program.json"
    if name != B3 and not load_cases().named(name).is_compared:
        Steps(out / name / "steps").once("quality-first", lambda: measured(around(ROOT)))
    if not ready.is_file():
        if place.exists():
            raise ExperimentError("ERR_CORE_PLACE", f"half a copy of the program is in {place}")
        place.parent.mkdir(exist_ok=True, mode=0o700)
        _tell(f"{name}: a copy of the program gets its mistake")
        cases = load_cases()
        case = cases.cases[0] if name == B3 else cases.named(name)
        commit = make_checkout(place, case)
        write_atomically(ready, json.dumps({"commit": commit}))
    words = [sys.executable, "-m", "harness_experiments.core", "story", name, "--out", str(out)]
    return subprocess.Popen(
        [*words, *(["--quick"] if is_quick else [])], env=around(place), cwd=place
    )


def _story(args: argparse.Namespace) -> int:
    """Inside of the copy."""
    out, name = args.out.resolve(), args.name
    base = short_base(secrets.token_hex(3))
    cases = load_cases()
    with alone(out / name / "at-work", base):
        bench = Bench(out, base, _tell, args.quick)
        began = time.monotonic()
        if name == B3:
            told = of_refusals(cases, Refusals(cases, bench).tell())
        else:
            case = cases.named(name)
            told = of_repair(case, Repair(cases, case, bench).tell(), out / name)
        day = datetime.now(UTC).strftime("%Y-%m-%d")
        about: dict[str, Any] = {"day": day, "seconds": round(time.monotonic() - began)}
        (out / RESULTS).mkdir(exist_ok=True, mode=0o700)
        found = {**about, "quick": args.quick, "settings": cases.sha256[name], **told}
        write_atomically(out / RESULTS / f"{name}.json", json.dumps(found, ensure_ascii=False))
    return DONE


def _quality(_args: argparse.Namespace) -> int:
    sys.stdout.write(json.dumps(quality()) + "\n")
    return DONE


def _report(args: argparse.Namespace) -> int:
    shelf = Shelf() if args.into is None else Shelf.below(args.into.resolve())
    if args.check:
        differs = check_page(shelf)
        if differs is not None:
            _tell(f"ERR_CORE_PAGE: {differs}")
        return DONE if differs is None else DIFFERS
    if args.sources:
        store(shelf, *(source.resolve() for source in args.sources))
    _tell(f"written: {write_page(shelf)}")
    return DONE


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_experiments.core")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run one case or all of them")
    run.add_argument("name", help="b1, b2, b3, b4, g2, g2-silent or all")
    run.add_argument("--out", type=Path, help="folder of the results (default: a new one)")
    run.add_argument("--quick", action="store_true", help="without the trials of the Arena")
    report = commands.add_parser("report", help="write docs/CORE-REPAIRS.md, or check it")
    report.add_argument(
        "--from", dest="sources", action="append", type=Path, help="folder with the results of runs"
    )
    report.add_argument("--check", action="store_true", help="only say whether it is right")
    report.add_argument("--into", type=Path, help="another folder than docs")
    commands.add_parser("quality", help="how well this checkout finds notes")
    # One case in a program of its own, out of the copy. `run` starts it.
    story = commands.add_parser("story")
    story.add_argument("name")
    story.add_argument("--out", type=Path, required=True)
    story.add_argument("--quick", action="store_true")
    return parser


def main(arguments: list[str] | None = None) -> int:
    args = _parser().parse_args(arguments)
    stop = Stop()
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, stop)
    try:
        return {"run": _run, "story": _story, "quality": _quality, "report": _report}[args.command](
            args
        )
    except (ExperimentError, ArenaError, CoreError, EvolveFailure) as error:
        why = str(error)
    except KernelError as error:
        why = f"{error.code}: {error.message}"
    except OSError as error:
        why = f"ERR_CORE_FILE: {error}"
    except KeyboardInterrupt:
        _tell("ERR_INTERRUPTED: stopped; --out with the same folder goes on")
        return INTERRUPTED
    # `run` says afterwards that a case broke off. Why it did stands only here.
    _tell(f"{args.name} broke off, {why}" if args.command == "story" else why)
    return REFUSED


if __name__ == "__main__":
    raise SystemExit(main())
