"""Does a move of the overlay and ends itself with SIGKILL when it has come to a step. The switch
tells its steps to whoever listens, so nothing in the product knows of this."""

from __future__ import annotations

import os
import signal
import sys
from pathlib import Path

from harness_evolve.overlay.switch import Disturbed, Switch
from tests.harness_evolve.overlay.overlay_support import REFUSED, to_overlay


def main(step: str, checkout: str, state: str, *commits: str) -> None:
    left = int(step)

    def tells(_: str) -> None:
        nonlocal left
        left -= 1
        if left == 0:
            os.kill(os.getpid(), signal.SIGKILL)

    switch = Switch(Path(checkout), Path(state), tells)
    if commits:
        try:
            switch.go(to_overlay(*commits))
        except Disturbed as problem:
            sys.exit(f"{REFUSED}: {problem}")
    else:
        switch.recover()


if __name__ == "__main__":
    main(*sys.argv[1:])
