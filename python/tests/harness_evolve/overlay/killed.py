"""Does a move of the overlay and sends itself a signal when it has come to a step. The switch
tells its steps to whoever listens, so nothing in the product knows of this."""

from __future__ import annotations

import json
import os
import sys
from contextlib import nullcontext
from pathlib import Path

from harness_evolve.overlay.cli import says
from harness_evolve.overlay.journal import Move, Ref
from harness_evolve.overlay.switch import Disturbed, Switch
from harness_protocol.client import KernelClient
from tests.harness_evolve.overlay.overlay_support import KERNEL, REFUSED, WRITES


def main(step: str, number: str, checkout: str, state: str, wanted: str = "") -> None:
    left = int(step)

    def tells(now: str) -> None:
        nonlocal left
        says(now)
        if now == "journal" and WRITES in os.environ:
            Path(checkout, os.environ[WRITES]).write_text("γραμμένο στη μέση\n", encoding="utf-8")
        left -= 1
        if left == 0:
            os.kill(os.getpid(), int(number))

    home = os.environ.get(KERNEL)
    # The client has a thread of its own, and a stop can come to that one.
    with nullcontext() if home is None else KernelClient.connect(Path(home), "system"):
        works(Switch(Path(checkout), Path(state), tells), wanted)


def works(switch: Switch, wanted: str) -> None:
    if wanted:
        told = json.loads(wanted)
        told["refs"] = tuple(Ref(**one) for one in told["refs"])
        try:
            switch.go(Move(**told))
        except Disturbed as problem:
            sys.exit(f"{REFUSED}: {problem}")
    else:
        switch.recover()


if __name__ == "__main__":
    main(*sys.argv[1:])
