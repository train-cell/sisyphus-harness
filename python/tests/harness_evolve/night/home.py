"""For the tests of the lasting program, which are not written in Python: what has to be in a home
before its night can try anything. A kernel of this home runs already.

    python -m tests.harness_evolve.night.home <app home> weakness
    python -m tests.harness_evolve.night.home <app home> measured <provider> <model> <version> <quantization>
"""  # noqa: E501

from __future__ import annotations

import sys
from pathlib import Path

from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelClient
from tests.harness_evolve.night.night_support import LOST
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_evolve.propose.propose_support import measured_in
from tests.harness_memory.memory_support import Lab


def main(home: Path, what: str, *named: str) -> None:
    with (
        KernelClient.connect(home, "system") as system,
        KernelClient.connect(home, "owner") as owner,
    ):
        if what == "measured":
            provider, model, version, quantization = named
            # Every exercise was right.
            about = Model(provider, model, version, quantization)
            measured_in(system, home, about, f"exam-{model}".replace(":", "-"), (12, 12, 12))
            return
        # Nobody has looked at these conversations yet: that is the first step of the night.
        work = Work(Lab(home, system, owner, None))  # type: ignore[arg-type]
        for number in range(2):
            work.run(f"δουλειά {number}", LOST)


if __name__ == "__main__":
    main(Path(sys.argv[1]), *sys.argv[2:])
