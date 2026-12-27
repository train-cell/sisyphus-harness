"""A search that is killed goes on where it was, and nothing happens twice (`lab_support.py`)."""

from __future__ import annotations

import signal
import time

from tests.harness_evolve.flaglab.lab_support import (
    A_SET,
    CACHE,
    EVIDENCE,
    FILTERS,
    Room,
    room,
)
from tests.harness_evolve.propose.propose_support import runs_of, used_tokens
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["room"]


def test_a_search_that_is_killed_again_and_again_makes_no_attempt_and_no_change_twice(
    room: Room,
) -> None:
    """The budget has room for these three switches and not for one more, and what a killed attempt
    has cost does not change what is tried."""
    room.write_tasks(token_limit=20_000)
    room.does(tokens=[[[FILTERS], 0.5]], slow_s=0.1)
    only = (FILTERS, CACHE, EVIDENCE)
    words = ("--tokens", str(4_100 * A_SET * 25 // 2), "--only", ",".join(only))
    # The usual values, all of them alone, the one that helps against nothing, and the last one.
    whole = A_SET * (1 + 5 + 3 + 3)
    for ends in (0, A_SET, A_SET + 7, whole):
        going = room.begun(*words)
        while not runs_of(room.desk):
            time.sleep(0.01)
        room.wait_for(ends)
        going.send_signal(signal.SIGKILL)
        going.communicate(timeout=PATIENCE_S)
    said = room.found(*words)
    done = [
        (one["run"], one["result"]["arm"], record["task_id"], record["repetition"])
        for one in room.ends()
        if not one["result"]["interrupted"]
        for record in [one["result"]["record"]]
    ]
    assert (len(done), len(set(done))) == (whole, whole)
    assert (said["kept"], said["against_now"]) == ([FILTERS], "helps")
    [candidate] = room.desk.candidates()
    assert candidate["candidate"]["candidate_id"] == said["candidate_id"]
    assert len(runs_of(room.desk)) == 3
    assert used_tokens(room.desk) == said["used"]["tokens"] <= int(words[1])
