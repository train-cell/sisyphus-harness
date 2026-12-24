"""`python -m harness_evolve`: what the engine has seen, as JSON (plan §10.1).

observe    reads the runs that have ended since the last time
cases      says what fails again and again
reproduce  tries the examples of one case with an arm of the arena

Both switches are off until the owner switches them on, and then nothing is asked of the kernel.
After Ctrl-C, SIGTERM or SIGHUP the arm is ended too, the exit code is 130, and the same command
goes on where it was.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

from harness_memory.long_command import begin
from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe import Observer, open_cases, reproduce


def _options(arguments: list[str] | None) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    for name in ("observe", "cases", "reproduce"):
        command = commands.add_parser(name)
        command.add_argument("--app-home", type=Path, required=True)
        if name == "reproduce":
            command.add_argument("--case", required=True)
            command.add_argument("--arm", type=Path, required=True, help="one arm, as JSON")
            command.add_argument("--allow-live", action="store_true", help="it is a real model")
            command.add_argument("--prices", type=Path)
    return options.parse_args(arguments)


def main(arguments: list[str] | None = None) -> int:
    given = _options(arguments)
    try:
        with KernelClient.connect(given.app_home, "system") as system:
            found = _found(system, given)
    except (EvolveFailure, KernelError) as failure:
        print(f"evolve: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"evolve: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("evolve: stopped; the same command goes on where it was", file=sys.stderr)
        return 130
    print(json.dumps(found, ensure_ascii=False, default=str))
    return 0


def _found(system: KernelClient, given: argparse.Namespace) -> object:
    clock = SystemClock()
    if given.command == "observe":
        return asdict(Observer(system, clock).look())
    overview = open_cases(system, clock)
    if given.command == "cases":
        return asdict(overview)
    case = next((case for case in overview.cases if case.case_id == given.case), None)
    if case is None:
        raise EvolveFailure("ERR_CASE", "no such case is open")
    try:
        arm = json.loads(given.arm.read_text(encoding="utf-8"))
    except (OSError, ValueError) as problem:
        raise EvolveFailure("ERR_ARM", f"{given.arm} cannot be read: {problem}") from None
    if not isinstance(arm, dict):
        raise EvolveFailure("ERR_ARM", f"{given.arm} holds no arm; docs/guides/ARENA.md shows one")
    done = reproduce(
        system, given.app_home, case, arm, allow_live=given.allow_live, prices=given.prices
    )
    return {**asdict(done), "shown_by": done.shown_by}


if __name__ == "__main__":
    begin("harness_evolve", "reproduce", main)
