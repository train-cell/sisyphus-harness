"""The beginning of a scenario of suite B on a computer that is busy. Its kernel is a real one."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_experiments.core.learned import learn
from harness_protocol.client import KernelClient
from tests.harness_protocol.client_support import (
    kill_kernel,
    make_home,
    quiet_computer,
    start_kernel,
)

LINES = ("Κράτα το έργο.", "Write only into the project.")


@pytest.fixture
def machine(tmp_path: Path) -> Path:
    """A load of two for each processor."""
    made = quiet_computer(tmp_path / "busy")
    (made / "proc/loadavg").write_text(load(2.0 * (os.cpu_count() or 1)), encoding="utf-8")
    return made


@pytest.fixture
def home(machine: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("HARNESS_SENSORS", str(machine))
    made = make_home()
    kernel = start_kernel(made)
    try:
        yield made
    finally:
        kill_kernel(kernel)


def load(average: float) -> str:
    return f"{average:.2f} {average:.2f} {average:.2f} 1/500 12345\n"


def test_what_was_learned_before_waits_for_a_free_computer(home: Path, machine: Path) -> None:
    heard = list[str]()

    def waits(why: str) -> None:
        heard.append(why)
        if len(heard) == 3:
            (machine / "proc/loadavg").write_text(load(0.1), encoding="utf-8")

    with KernelClient.connect(home, "owner") as owner, KernelClient.connect(home, "system") as asks:
        owner.call("guards.set_killswitch", {"evolution_enabled": True, "growth_enabled": True})
        said = learn(asks, home, "small-one", LINES, waits=waits, pause_s=0.2)
        found = asks.call("store.list_artifacts", {"limit": 50})["items"]
    assert len(heard) >= 3
    assert set(heard) == {"background work waits: load"}
    live = {one["artifact_id"]: one["current_sha256"] for one in found}
    assert live[said["artifact_id"]] == said["sha256"]
    assert all(line in said["text"] for line in LINES)


def test_a_scenario_that_broke_off_while_it_waited_goes_on(home: Path, machine: Path) -> None:
    """Whoever stops it there and begins again later asks for the same run, with the same end."""

    def stops(why: str) -> None:
        raise KeyboardInterrupt(why)

    def waits(why: str) -> None:
        (machine / "proc/loadavg").write_text(load(0.1), encoding="utf-8")

    with KernelClient.connect(home, "owner") as owner:
        owner.call("guards.set_killswitch", {"evolution_enabled": True, "growth_enabled": True})
    with KernelClient.connect(home, "system") as first, pytest.raises(KeyboardInterrupt):
        learn(first, home, "small-one", LINES, waits=stops, pause_s=0.2)
    with KernelClient.connect(home, "system") as asks:
        said = learn(asks, home, "small-one", LINES, waits=waits, pause_s=0.2)
        found = asks.call("store.list_artifacts", {"limit": 50})["items"]
    live = {one["artifact_id"]: one["current_sha256"] for one in found}
    assert live[said["artifact_id"]] == said["sha256"]
