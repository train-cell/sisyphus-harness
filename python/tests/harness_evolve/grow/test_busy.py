"""A busy computer makes growth rest (plan §10.6). The kernel reads the load of the computer again
after a second, from the files that the kernel reads (here the folder beside the home, which the
test writes the way Linux writes `proc/loadavg`). While the load is high the growth answers with the
kernel's reason, asks nobody and keeps no trial; once the load is quiet it goes on the same day,
which shows that the busy attempt was not counted."""

from __future__ import annotations

from pathlib import Path

from harness_evolve.grow.grow import Grown, NoGrowth
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    grow,
    two_gaps,
)
from tests.harness_evolve.grow.test_grow import staged
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_protocol.client_support import wait_until

__all__ = ["desk"]

BUSY = "900.00 900.00 900.00 9/500 12345\n"


def waits(made: Desk) -> list[str]:
    found: list[str] = made.system.call("kernel.resource_status")["machine"]["background_waits_for"]
    return found


def test_a_busy_computer_rests_and_asks_nobody_and_a_quiet_one_goes_on(
    desk: Desk, tmp_path: Path
) -> None:
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    load = desk.home.with_name(f"{desk.home.name}-machine") / "proc" / "loadavg"
    quiet = load.read_text(encoding="utf-8")
    load.write_text(BUSY, encoding="utf-8")
    assert wait_until(lambda: "load" in waits(desk), 30), "the kernel did not see the load"
    busy_folder = folder_at(tmp_path, "busy")
    busy = grow(desk, a_writer(busy_folder), gap_named(desk, CAPABILITY))
    assert isinstance(busy, NoGrowth) and busy.code == "rests", busy
    assert "load" in busy.why, busy
    assert not (busy_folder / "asked.json").exists()
    assert staged(desk) == []

    load.write_text(quiet, encoding="utf-8")
    assert wait_until(lambda: not waits(desk), 30), "the kernel did not see the quiet load"
    quiet_folder = folder_at(tmp_path, "quiet")
    outcome = grow(desk, a_writer(quiet_folder), gap_named(desk, CAPABILITY))
    assert isinstance(outcome, Grown), outcome
    assert (quiet_folder / "asked.json").exists()
