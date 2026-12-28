"""Command line of the pilot: Suite A, G1 and experiment E6 of the plan (§11.5, §11.6).

    python -m harness_experiments.pilot run a1    which skill fits a request
    python -m harness_experiments.pilot run a2    short words, and a shortened conversation
    python -m harness_experiments.pilot run a4    what was refused stays outside
    python -m harness_experiments.pilot run g1    a tool that is missing again and again
    python -m harness_experiments.pilot run e6    five changes, from two failures on
    python -m harness_experiments.pilot run all   all of them, beside each other
        --quick     without the trials: a story ends with its proposal
        --out F     the folder of the results. The same one goes on with a stopped run
    python -m harness_experiments.pilot report    writes the page of the stored results
        --from F    stores the results in F first
        --check     runs nothing, and compares the page

The models are played. Everything else is the program: kernel, store, observer, engine, Arena, gate
and command line. Nothing is paid, and nothing leaves this computer. A whole trial has about two
thousand attempts, so E6 takes some hours, and so does G1.

The value of `run` is one line of JSON on the standard output, and what is going on stands on the
standard error. Exit codes: 0 when all ended as the plan wants it, 1 when one did not, or when the
page is not the one of the stored results, 2 when something was refused or broke off, 130 when it
was stopped.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import locked, write_atomically
from harness_protocol.client.errors import KernelError

from harness_experiments.__main__ import DIFFERS, DONE, INTERRUPTED, REFUSED, Stop
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT, alone, short_base
from harness_experiments.pilot import containment, follow, skills
from harness_experiments.pilot.gaps import load_gaps
from harness_experiments.pilot.growing import Growing
from harness_experiments.pilot.grown import of_growth
from harness_experiments.pilot.learning import Bench, Learning
from harness_experiments.pilot.page import Shelf, check_page, store, write_page
from harness_experiments.pilot.person import Json
from harness_experiments.pilot.settings import commit, program_sha256, settings_sha256
from harness_experiments.pilot.stories import Stories, load_stories
from harness_experiments.pilot.summary import (
    ABOUT,
    COMMIT,
    G1,
    GAPS,
    RESULTS,
    SETTINGS,
    STATUS,
    SUITE_A,
    of_story,
    results_in,
    whole,
)

# What cannot be told before something else is told stands behind it. The rest goes on beside it.
CHAINS: Final[tuple[tuple[str, ...], ...]] = (
    ("a1", "a2"),
    ("no-gain", "a4"),
    ("kept", "taken-back"),
    ("worse",),
    ("one-protected",),
    (G1,),
)
E6, ALL = "e6", "all"
# A program ends with the one that has started it, however that one ends: a line of scenarios with
# `run`, and `run` with the command line.
TIED: Final = "--stop-when-stdin-closes"
# So long a new line waits for one of a program that was killed. That one ends its own programs
# first, and in a trial this has taken eleven seconds.
ENDS_S: Final = 60.0


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m harness_experiments.pilot")
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="run one scenario, E6 or all of them")
    run.add_argument("name", help="a1, a2, a4, g1, e6 or all")
    run.add_argument("--out", type=Path, help="folder of the results (default: a new one)")
    run.add_argument("--quick", action="store_true", help="without the trials of the Arena")
    run.add_argument(TIED, dest="is_tied", action="store_true", help="end when nobody holds it")
    # One line of scenarios in a program of its own. `run` starts it.
    chain = commands.add_parser("chain")
    chain.add_argument("parts", nargs="+")
    chain.add_argument("--out", type=Path, required=True)
    chain.add_argument("--quick", action="store_true")
    chain.add_argument(TIED, dest="is_tied", action="store_true")
    report = commands.add_parser("report", help="the page of stored results")
    report.add_argument("--from", dest="source", type=Path, help="folder of a run of all")
    report.add_argument("--check", action="store_true", help="run nothing, compare only")
    report.add_argument("--into", type=Path, help="another folder for the page and its results")
    return parser


def _tell(text: str) -> None:
    sys.stderr.write(f"pilot: {text}\n")
    sys.stderr.flush()


def _run(args: argparse.Namespace) -> int:
    # The engine works in the checkout, and the kernel keeps every home out of the reach of a task.
    stories = load_stories()
    chains = chains_of(args.name, stories, quick=args.quick)
    out = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix="pilot-")).resolve()
    if out.is_relative_to(ROOT):
        raise ExperimentError(
            "ERR_PILOT_PLACE", "the results cannot stand inside the project; --out names a folder"
        )
    _tell(f"the results are kept in {out}; if this stops, --out with this folder goes on")
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    about: Json = {
        "quick": args.quick,
        SETTINGS: settings_sha256(stories),
        GAPS: load_gaps().sha256,
        "program": program_sha256(),
    }
    _is_for_one_kind_of_run(out, about)
    _side_by_side(chains, out, quick=args.quick)
    names = {name for chain in chains for name in chain}
    results = results_in(out / RESULTS)
    found = whole({name: one for name, one in results.items() if name in names})
    sys.stdout.write(json.dumps({"status": STATUS, "out": str(out), **found}, ensure_ascii=False))
    sys.stdout.write("\n")
    return DONE if found["ok"] else DIFFERS


def _is_for_one_kind_of_run(out: Path, about: Json) -> None:
    """A folder goes on with the run that began in it. Results of a quick look and of a whole run,
    of two settings or of two states of the program are never put together."""
    place = out / ABOUT
    if not place.is_file():
        write_atomically(place, json.dumps({**about, COMMIT: commit()}) + "\n")
        return
    began = json.loads(place.read_text(encoding="utf-8"))
    # Another commit with the same program is no other run.
    if {name: one for name, one in began.items() if name != COMMIT} != about:
        raise ExperimentError(
            "ERR_PILOT_PLACE",
            "this folder has another run: with or without --quick, with other settings, or from "
            "before the program was changed",
        )


def chains_of(name: str, stories: Stories, *, quick: bool) -> list[tuple[str, ...]]:
    """What has to run for one name. A story that goes on from the word of the gate has nothing to
    go on from when the trials are left out."""
    names = (*SUITE_A, G1, E6, ALL)
    if name not in names:
        raise ExperimentError(
            "ERR_PILOT_UNKNOWN", f"there is no scenario {name!r}. There are: {', '.join(names)}"
        )
    if name in (ALL, E6):
        later = {story.id for story in stories.stories if quick and story.after is not None}
        out = later | (set() if name == ALL else {*SUITE_A, G1})
        parts = [tuple(one for one in chain if one not in out) for chain in CHAINS]
        return [chain for chain in parts if chain]
    [chain] = [chain for chain in CHAINS if name in chain]
    # The others need nothing. A4 looks at the home of a change that was refused.
    return [chain] if name == "a4" else [(name,)]


def _side_by_side(chains: Sequence[Sequence[str]], out: Path, *, quick: bool) -> None:
    """Each line is a program of its own. When one of them fails, the others end what they do."""
    command = [sys.executable, "-m", "harness_experiments.pilot", "chain"]
    more = ["--out", str(out), TIED, *(["--quick"] if quick else [])]
    # Nothing is written into these pipes. They close when this program ends, a kill included.
    started = {
        chain[0]: subprocess.Popen([*command, *chain, *more], stdin=subprocess.PIPE)
        for chain in chains
    }
    try:
        failed = _first_failed(started)
    finally:
        # Only after a stop or an error of one of them is another one still at work.
        for program in started.values():
            if program.poll() is None:
                program.send_signal(signal.SIGTERM)
        for program in started.values():
            program.wait()
            if program.stdin is not None:
                program.stdin.close()
    if failed is not None:
        raise ExperimentError("ERR_PILOT_FAILED", f"broke off: {failed}")


def _first_failed(started: Mapping[str, subprocess.Popen[bytes]]) -> str | None:
    waits = dict(started)
    while waits:
        for name, program in list(waits.items()):
            if program.poll() is None:
                continue
            if program.returncode != DONE:
                return name
            del waits[name]
        time.sleep(0.2)
    return None


def names_of(out: Path, chain: str) -> Path:
    """Where the kernels of one line get their short names. The same for the same folder, so that
    the next start takes away what a killed one has left there."""
    return short_base(hashlib.sha256(f"{out}\0{chain}".encode()).hexdigest()[:6])


def _ends_with(pipe: int) -> None:
    """Whoever has started this program holds the other end of the pipe and writes nothing."""
    while os.read(pipe, 1):
        pass
    # Said to the first thread itself. It mostly waits for a program, and a signal wakes only the
    # thread that gets it.
    signal.pthread_kill(threading.main_thread().ident or 0, signal.SIGTERM)


def _wait_for_a_killed_one(place: Path, name: str) -> None:
    """Whoever still works here after this time was not killed, and the lock says so then."""
    until = time.monotonic() + ENDS_S
    is_told = False
    while time.monotonic() < until:
        try:
            with locked(place):
                return
        except ArenaError as busy:
            if busy.code != "ERR_RUN_BUSY":
                raise
        if not is_told:
            _tell(f"{name}: waits for an earlier run in this folder, which has to end first")
            is_told = True
        time.sleep(0.5)


def _chain(args: argparse.Namespace) -> int:
    out = args.out.resolve()
    results = out / RESULTS
    base = names_of(out, args.parts[0])
    place = out / "at-work" / args.parts[0]
    _wait_for_a_killed_one(place, args.parts[0])
    with alone(place, base):
        bench = Bench(out, base, _tell, args.quick)
        ways = _ways(bench, load_stories())
        for part in args.parts:
            place = results / f"{part}.json"
            if place.is_file():
                _tell(f"{part}: was done before")
                continue
            began = time.monotonic()
            found = ways[part]()
            found |= {
                "quick": args.quick,
                "seconds": round(time.monotonic() - began),
                "day": datetime.now(UTC).strftime("%Y-%m-%d"),
            }
            results.mkdir(exist_ok=True, mode=0o700)
            write_atomically(place, json.dumps(found, ensure_ascii=False, indent=1) + "\n")
    return DONE


def _ways(bench: Bench, stories: Stories) -> dict[str, Callable[[], Json]]:
    def told(name: str) -> Callable[[], Json]:
        def tell() -> Json:
            story = stories.named(name)
            end = Learning(stories, story, bench).tell()
            return of_story(story, end, bench.out / name)

        return tell

    return {
        "a1": lambda: skills.Skills(bench).tell(skills.load_requests()),
        "a2": lambda: follow.both(bench),
        "a4": containment.Containment(stories, bench).tell,
        G1: lambda: _g1(bench),
        **{story.id: told(story.id) for story in stories.stories},
    }


def _g1(bench: Bench) -> Json:
    gaps = load_gaps()
    return of_growth(gaps, Growing(gaps, bench).tell(), bench.out / G1)


def _report(args: argparse.Namespace) -> int:
    shelf = Shelf() if args.into is None else Shelf.below(args.into.resolve())
    if args.check:
        differs = check_page(shelf)
        if differs is not None:
            _tell(f"ERR_PILOT_PAGE: {differs}")
        return DONE if differs is None else DIFFERS
    if args.source is not None:
        store(args.source.resolve(), shelf)
    _tell(f"written: {write_page(shelf)}")
    return DONE


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    stop = Stop()
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, stop)
    try:
        if getattr(args, "is_tied", False):
            threading.Thread(target=_ends_with, args=(sys.stdin.fileno(),), daemon=True).start()
        return {"run": _run, "chain": _chain, "report": _report}[args.command](args)
    except (ExperimentError, ArenaError) as error:
        why = str(error)
    except KernelError as error:
        why = f"{error.code}: {error.message}"
    except OSError as error:
        why = f"ERR_PILOT_FILE: {error}"
    except KeyboardInterrupt:
        _tell("ERR_INTERRUPTED: stopped; --out with the same folder goes on")
        return INTERRUPTED
    # `run` says afterwards that one of its lines broke off. Why it did stands only here.
    _tell(why if args.command != "chain" else f"{args.parts[0]} broke off, {why}")
    return REFUSED


if __name__ == "__main__":
    raise SystemExit(main())
