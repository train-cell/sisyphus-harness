"""`python -m harness_evolve homeostasis {accounts,review}` (plan §10.7, H3).

accounts  shows the 30-day account of each plugin and what the rules would decide. Writes nothing.
review    looks at the work that has ended since the last time, when `evolve.observe` is on. Then it
          applies the rules, when the switch `evolve.homeostasis` is on, and lists the proposals.
          `--archive ID` and `--restore ID` are the acts of the owner: a person approves an archive
          and undoes one. The command for a person is `plugins`, which asks before it does that.

The answer is JSON, and `--json` says the same. Exit codes (H12): 0 done, 2 not understood or no
such plugin, 3 a person is needed, 4 refused, 6 the kernel is not there, 130 stopped.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any, Final

from harness_protocol.client import KernelClient, KernelError

from harness_evolve.clock import SystemClock
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis.review import Homeostasis
from harness_evolve.observe import Observer

REFUSED: Final = 4
EXIT: Final[Mapping[str, int]] = {
    "ERR_NOT_FOUND": 2,
    "ERR_NO_PLUGIN": 2,
    "ERR_APPROVAL_REQUIRED": 3,
    "ERR_CLOSED": 6,
    "ERR_CONNECT": 6,
    "ERR_CONNECTION_LOST": 6,
    "ERR_DEADLINE": 6,
    "ERR_KERNEL_NOT_RUNNING": 6,
    "ERR_TOKEN_FILE": 6,
}


def main(arguments: Sequence[str]) -> int:
    given = _options(arguments)
    try:
        found = _run(given)
    except (EvolveFailure, KernelError) as failure:
        print(f"homeostasis: {failure.code}: {failure.message}", file=sys.stderr)
        return EXIT.get(failure.code, REFUSED)
    except (OSError, ValueError) as problem:
        print(f"homeostasis: {problem}", file=sys.stderr)
        return 6
    except KeyboardInterrupt:
        print("homeostasis: stopped", file=sys.stderr)
        return 130
    print(json.dumps(found, ensure_ascii=False))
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
    with KernelClient.connect(given.app_home, "system") as system:
        if given.command == "accounts":
            return asdict(Homeostasis(system, given.app_home, SystemClock()).accounts())
        if given.archive is None and given.restore is None:
            # Its own switch says whether it looks. It keeps codes and numbers, and no words.
            Observer(system, SystemClock()).look()
            return asdict(Homeostasis(system, given.app_home, SystemClock()).review())
        with KernelClient.connect(given.app_home, "owner") as owner:
            decider = Homeostasis(system, given.app_home, SystemClock(), owner=owner)
            if given.archive is not None:
                return asdict(decider.approve_archive(given.archive))
            return asdict(decider.restore(given.restore))
