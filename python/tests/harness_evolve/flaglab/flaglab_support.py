"""A real kernel with the flag lab's switches on, for the tests of the flag lab that need one.

The kernel is the real one. Nothing here runs an arm or a comparison: the tests that need those are
not in this folder yet (see the trace of M4.5).
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from harness_evolve.clock import SimClock
from harness_evolve.switches import PROPOSE
from harness_protocol.client import KernelClient
from tests.harness_memory.memory_support import Lab as KernelLab
from tests.harness_memory.memory_support import a_lab

MODEL = "local/small"
START = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
Json = dict[str, Any]
# Ten years: the kernel reads the real time, and a test window must not end before it is read.
MINUTES = 10 * 365 * 24 * 60.0


@dataclass
class Scene:
    kernel: KernelLab
    home: Path
    clock: SimClock

    @property
    def system(self) -> KernelClient:
        return self.kernel.system

    def switch_on(self) -> None:
        """The owner switches the flag lab on, and the changes of the engine stay on."""
        value = {"kind": "switch", "value": True}
        off = {"kind": "switch", "value": False}
        params: Json = {"flag_id": PROPOSE, "model_id": "*", "value": value}
        params |= {"default_value": off, "proven_benefit": False}
        self.kernel.owner.call("flags.set", params)
        self.kernel.owner.call(
            "guards.set_killswitch", {"evolution_enabled": True, "growth_enabled": True}
        )


@pytest.fixture
def scene() -> Iterator[Scene]:
    """A real kernel with the switches on."""
    for kernel in a_lab():
        made = Scene(kernel, kernel.home, SimClock(START))
        made.switch_on()
        yield made
