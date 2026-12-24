"""`python -m harness_evolve homeostasis {accounts,review} --json` (plan §10.7, H3).

accounts  shows the 30-day account of each plugin and what the rules would decide. It writes
          nothing.
review    applies the rules when the switch `evolve.homeostasis` is on, and lists the proposals.
          `--archive ID` and `--restore ID` are the owner's own acts: a person approves an archive
          and undoes one. The output is JSON in every case; `--json` is accepted for the same
          meaning.

Exit codes: 0 when the answer is given, 1 when the kernel or a rule refuses it, 2 when the command
is not understood.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any

from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis.review import Homeostasis


def main(arguments: Sequence[str]) -> int:
    given = _options(arguments)
    try:
        found = _run(given)
    except (EvolveFailure, KernelError) as failure:
        print(f"homeostasis: {failure.code}: {failure.message}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as problem:
        print(f"homeostasis: {problem}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("homeostasis: stopped; nothing was changed by this command", file=sys.stderr)
        return 130
    print(json.dumps(found, ensure_ascii=False, default=str))
    return 0


def _options(arguments: Sequence[str]) -> argparse.Namespace:
    options = argparse.ArgumentParser(prog="harness_evolve homeostasis", description=__doc__)
    commands = options.add_subparsers(dest="command", required=True)
    accounts = commands.add_parser("accounts")
    review = commands.add_parser("review")
    for command in (accounts, review):
        command.add_argument("--app-home", type=Path, required=True)
        command.add_argument("--json", action="store_true", help="JSON, which is always given")
    acts = review.add_mutually_exclusive_group()
    acts.add_argument("--archive", metavar="ID", help="the owner approves an archive")
    acts.add_argument("--restore", metavar="ID", help="the owner brings an archived plugin back")
    return options.parse_args(list(arguments))


def _run(given: argparse.Namespace) -> Any:
    if given.command == "accounts":
        with KernelClient.connect(given.app_home, "system") as system:
            return asdict(_look(system, given, apply=False))
    if given.archive is None and given.restore is None:
        with KernelClient.connect(given.app_home, "system") as system:
            return asdict(_look(system, given, apply=True))
    with (
        KernelClient.connect(given.app_home, "system") as system,
        KernelClient.connect(given.app_home, "owner") as owner,
    ):
        decider = Homeostasis(system, given.app_home, SystemClock(), owner=owner)
        if given.archive is not None:
            return asdict(decider.approve_archive(given.archive))
        return asdict(decider.restore(given.restore))


def _look(system: KernelClient, given: argparse.Namespace, *, apply: bool) -> Any:
    decider = Homeostasis(system, given.app_home, SystemClock())
    return decider.review() if apply else decider.accounts()
