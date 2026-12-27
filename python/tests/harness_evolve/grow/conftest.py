from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.switches import OBSERVE, PROPOSE
from tests.harness_evolve.grow.grow_support import Moved
from tests.harness_evolve.observe.evolve_support import a_work, work
from tests.harness_evolve.propose.propose_support import Desk, desk

__all__ = ["desk", "moved", "work"]


@pytest.fixture
def moved(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Moved]:
    """A home whose kernel and engine clocks can be moved by days. A debug kernel moves its clock by
    the number of milliseconds in the file that HARNESS_CLOCK names."""
    file = tmp_path / "clock"
    file.write_text("0")
    monkeypatch.setenv("HARNESS_CLOCK", str(file))
    for running in a_work():
        running.switch(OBSERVE)
        running.switch(PROPOSE)
        made = Desk(running)
        made.switches(True, True)
        yield Moved(made, file)
