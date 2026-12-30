"""`python -m harness_evolve.grow grow --app-home HOME --writer FILE [--language el|en] [--new]
[--inventory FILE] [--timezone ZONE] [WORDS]`

Makes one new tool pack for the words of the owner (`/grow …`), or without words for a tool that was
missing again and again, and prints what came of it as JSON. When none was missing and the zone is
known, it looks for a job as `job` does. The steps are told on standard error,
each as it happens. Nothing that is in use changes: the pack waits for its trial and for a person.

`python -m harness_evolve.grow job --app-home HOME --timezone ZONE [--language el|en]`

Offers one job for a work that the owner asks for again and again at about the same time (`job.py`).
No model is asked for it.

`python -m harness_evolve.grow add --app-home HOME --what FILE [--look]`

Takes in a tool pack that a person brings (`brought.py`). With `--look` it only says whether a trial
can show anything of it, and what that may use.

The words of the owner do not stand in the list of processes: like the arena, the program starts
itself again with its arguments through a pipe. After Ctrl-C or SIGTERM the program of the model is
stopped, the exit code is 130, and the same command goes on where it was.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any, Final

from harness_memory.long_command import begin
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.grow import words
from harness_evolve.grow.brought import Bringer, brought_in
from harness_evolve.grow.grow import Grown, NoGrowth, Outcome, case_of_wish, grow_for
from harness_evolve.grow.job import grow_job
from harness_evolve.grow.look import GUIDES, Inventory, Named, guides_in
from harness_evolve.grow.plugin import ToolWriter
from harness_evolve.grow.trigger import gap_named, goal_of, open_ones, wish_of
from harness_evolve.observe.cases import GAP, REPEAT
from harness_evolve.observe.examples import ENGLISH, GREEK
from harness_evolve.propose.operators import Say, say
from harness_evolve.propose.writer import Model
from harness_evolve.switches import OBSERVE, is_on

COMMAND: Final = "grow"
ADD: Final = "add"
JOB: Final = "job"
# A job that is made, or that waits for others, is the answer of a look that has found no gap.
IS_A_JOB: Final = frozenset({"waits", "later"})
STOPPED: Final = 130


def _options(arguments: Sequence[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve.grow", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    command = commands.add_parser(COMMAND)
    command.add_argument("--app-home", type=Path, required=True)
    command.add_argument("--writer", type=Path, required=True, help="the program of the model")
    command.add_argument("--inventory", type=Path, help="the tools, commands and flags as JSON")
    command.add_argument("--language", choices=(ENGLISH, GREEK), default=ENGLISH)
    command.add_argument("--new", action="store_true", help="what is there already is not it")
    command.add_argument("--timezone", help="the clock of the owner")
    command.add_argument("words", nargs="*", help="what the owner asked for, if anything")
    add = commands.add_parser(ADD)
    add.add_argument("--app-home", type=Path, required=True)
    add.add_argument("--what", type=Path, required=True, help="what is brought, as JSON")
    add.add_argument("--look", action="store_true", help="only say what its trial would be")
    job = commands.add_parser(JOB)
    job.add_argument("--app-home", type=Path, required=True)
    job.add_argument("--timezone", required=True, help="the clock of the owner, as Europe/Athens")
    job.add_argument("--language", choices=(ENGLISH, GREEK), default=ENGLISH)
    return options.parse_args(list(arguments) if arguments is not None else None)


def main(arguments: list[str] | None = None) -> int:
    given = _options(arguments)
    try:
        with KernelClient.connect(given.app_home, "system") as system:
            found = _found(system, given)
    except (EvolveFailure, KernelError) as failure:
        print(f"grow: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"grow: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("grow: stopped", file=sys.stderr)
        return STOPPED
    print(json.dumps(found, ensure_ascii=False, indent=2))
    return 0


def _found(system: KernelClient, given: argparse.Namespace) -> dict[str, Any]:
    if given.command == ADD:
        return _brought(system, given)
    if given.command == JOB:
        made = _job(system, given)
        # Nobody has looked at the runs, so it says nothing about the habits of the owner.
        if isinstance(made, NoGrowth) and made.code == "no_routine" and not is_on(system, OBSERVE):
            made = NoGrowth("no_routine", say(words.OBSERVER_OFF, given.language))
        return _said(made)
    return _said(_grown(system, given))


def _job(system: KernelClient, given: argparse.Namespace) -> Outcome:
    clock, zone = SystemClock(), given.timezone
    return grow_job(system, given.app_home, clock, zone, given.language, progress=_step)


def _brought(system: KernelClient, given: argparse.Namespace) -> dict[str, Any]:
    bringer = Bringer(system, given.app_home, SystemClock(), brought_in(given.what))
    return bringer.look() if given.look else bringer.bring()


def _grown(system: KernelClient, given: argparse.Namespace) -> Outcome:
    clock, language = SystemClock(), given.language
    writer, inventory = _writer(given.writer, language), _inventory(given.inventory)
    wish = " ".join(given.words).strip()
    if wish:
        found = wish_of(f"/grow {wish}", language)
        assert found is not None
        # The words name an open gap of the owner's runs when they can. Else the wish is the case.
        case = gap_named(system, clock, wish, found.language) or case_of_wish(found)
    else:
        gaps = open_ones(system, clock, GAP)
        if not gaps:
            return _no_gap(system, clock, given)
        case = replace(gaps[0], language=language)
    return grow_for(
        system,
        given.app_home,
        clock,
        case,
        writer=writer,
        wish=wish,
        inventory=inventory,
        is_new=given.new,
        progress=_step,
    )


def _no_gap(system: KernelClient, clock: SystemClock, given: argparse.Namespace) -> Outcome:
    """Nothing is missing, but a work that comes again and again is worth a word. At the same time
    of the day it can be a job. Else a skill helps, which is a smaller change than a tool."""
    language = given.language
    if given.timezone is not None:
        made = _job(system, given)
        if isinstance(made, Grown) or made.code in IS_A_JOB:
            return made
    if repeats := open_ones(system, clock, REPEAT):
        case = repeats[0]
        goal, times = goal_of(system, case), case.independent
        return NoGrowth("repeat", say(words.REPEATED, language).format(times=times, goal=goal))
    if not is_on(system, OBSERVE):
        return NoGrowth("no_gap", say(words.OBSERVER_OFF, language))
    return NoGrowth("no_gap", say(words.NO_GAP, language))


def _step(text: str) -> None:
    """One step, on standard error as it happens. The result on standard output stays one JSON."""
    print(text, file=sys.stderr, flush=True)


def _said(outcome: Outcome) -> dict[str, Any]:
    if isinstance(outcome, Grown):
        receipt = outcome.receipt
        numbers = ("checks_passed", "checks_total", "negative_refused", "negative_total")
        return {
            "outcome": "staged",
            "candidate_id": outcome.candidate_id,
            "artifact_id": outcome.artifact_id,
            "sha256": outcome.sha256,
            "change": outcome.change,
            "kit": {name: receipt[name] for name in numbers},
            "in_use": False,
        }
    hit = outcome.looked.hit if outcome.looked is not None else None
    found = None
    if hit is not None and outcome.code == "found":
        found = {"kind": hit.kind, "name": hit.name, "action": hit.action, "command": hit.command}
    return {
        "outcome": "none",
        "code": outcome.code,
        "why": outcome.why,
        "found": found,
        "in_use": False,
    }


def _writer(path: Path, language: str) -> ToolWriter:
    """The program of the model and the model it is. The file is JSON: `command` (a list of words),
    `provider_id`, `model_id`, `version`, and optionally `quantization` and `most_usd`."""

    def wrong(text: Say, name: str = path.name) -> EvolveFailure:
        return EvolveFailure("ERR_WRITER", say(text, language).format(name=name))

    try:
        told = json.loads(path.read_text(encoding="utf-8"))
    except OSError:
        raise wrong(words.NO_FILE) from None
    except ValueError:
        raise wrong(words.NO_JSON) from None
    try:
        command, most_usd = told.pop("command"), told.pop("most_usd", None)
        model = Model(**told)
    except (AttributeError, KeyError, TypeError):
        raise wrong(words.WANTED) from None
    is_command = isinstance(command, list) and command and all(isinstance(w, str) for w in command)
    is_named = all(
        isinstance(one, str) and one for one in (model.provider_id, model.model_id, model.version)
    )
    is_price = most_usd is None or (type(most_usd) in (int, float) and 0 <= most_usd < math.inf)
    if not (is_command and is_named and is_price):
        raise wrong(words.EMPTY)
    if shutil.which(command[0]) is None:
        # Before anything is written down: a wrong name must not cost the owner an attempt.
        raise wrong(words.NO_PROGRAM, command[0])
    return ToolWriter(command, model, most_usd=most_usd)


def _inventory(path: Path | None) -> Inventory:
    """The tools, commands and flags of the program, and the guides that are read here."""
    guides = guides_in(GUIDES)
    if path is None:
        return Inventory(guides=guides)
    # The command line has written it a moment ago.
    try:
        told = dict(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        raise EvolveFailure("ERR_INVENTORY", f"{path.name} is no inventory") from None
    return Inventory(
        tools=_named(told, "tools"),
        commands=_named(told, "commands"),
        flags=_named(told, "flags"),
        guides=guides,
    )


def _named(told: dict[str, Any], key: str) -> tuple[Named, ...]:
    rows = told.get(key, [])
    if not isinstance(rows, list) or not all(
        isinstance(row, dict) and isinstance(row.get("name"), str) for row in rows
    ):
        raise EvolveFailure("ERR_INVENTORY", f"{key} is no list of named things")
    return tuple(
        Named(row["name"], *(str(row.get(more, "")) for more in ("summary", "called", "greek")))
        for row in rows
    )


if __name__ == "__main__":
    begin("harness_evolve.grow", (COMMAND,), main)
