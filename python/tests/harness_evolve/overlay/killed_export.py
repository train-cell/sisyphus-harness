"""Does an export and kills itself when it has come to a step, as `killed.py` does it with a switch.
The export tells its steps to whoever listens, so nothing in the product knows of this."""

from __future__ import annotations

import os
import signal
import sys
from pathlib import Path

from harness_evolve.overlay.export import Leaving, export
from harness_evolve.overlay.overlay import Overlay
from harness_protocol.client import KernelClient


def main(at: str, checkout: str, home: str, to: str) -> None:
    def tells(step: str) -> None:
        if step == at:
            os.kill(os.getpid(), signal.SIGKILL)

    with KernelClient.connect(Path(home), "system") as kernel:
        overlay = Overlay(Path(checkout), Path(home), kernel, tells)
        export(overlay, Leaving((), to, Path("/"), "A", "a@example.org"))


if __name__ == "__main__":
    main(*sys.argv[1:])
