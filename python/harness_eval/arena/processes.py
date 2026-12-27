"""The processes of an attempt: which exist, who started them, and how they are stopped.

A number alone proves nothing: the system gives the number of a process or a group to another
program later. So the start time belongs to it, and it is compared again right before each signal.
A group has the number of its first process. It is ours as long as nobody has waited for that one.
`leftovers.py` says when a process that nobody saw is ours.
"""

from __future__ import annotations

import os
import signal
import subprocess
import time
from collections.abc import Callable, Iterable
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path

from harness_eval.arena.bare_table import (
    answers_in_full,
    boot_name,
    open_names,
    rows,
    state_and_start,
)
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError

POLL_S = 0.02
KILL_WAIT_S = 5.0
# How often to look for processes that were started while the others were told to stand still.
FREEZE_ROUNDS = 20
SMALL_ENV = {"PATH": "/usr/bin:/bin"}
PROC = Path("/proc")
# The clock that a system derives a start time from can move by a second between two looks.
SAME_START_S = 1
# A program can end between the list and the question what it has open, so one no is not the last.
_LOOKS = 3


@dataclass(frozen=True)
class Process:
    pid: int
    parent: int
    group: int
    user: int
    memory_kb: int
    started: int


@dataclass(frozen=True)
class Identity:
    """What the journal keeps about a group, so that a later run can prove that it is the same."""

    group: int
    started: int | None
    boot: str | None


Table = dict[int, Process]


def process_table() -> Table:
    """Every live process. One that has ended and waits for its parent does not count."""
    for _ in range(_LOOKS):
        try:
            table = {row[0]: Process(*row) for row in rows(PROC)}
            in_full = answers_in_full(PROC)
        except (OSError, ValueError, IndexError) as error:
            raise _blind(f"the list of processes cannot be read: {error}") from error
        # We are alive, so a list without us is none. Nobody may read it as "there is nothing".
        if os.getpid() not in table:
            raise _blind("the system gives no list of processes")
        if in_full and _shows_what_they_use(table):
            return table
        time.sleep(POLL_S)
    raise _blind("the system names the processes and does not say what they have open")


def _blind(why: str) -> ArenaError:
    advice = (
        "When the runner itself is in a sandbox that forbids it, start the runner outside of it"
    )
    return ArenaError(NO_PROCESS_TABLE, f"{why}. {advice}")


def _shows_what_they_use(table: Table) -> bool:
    """Whether the system answers about others of this user at all. Some sandboxes let a program
    see who is there and hide the rest, and a lost child would look like a stranger then."""
    others = [pid for pid, item in table.items() if item.user == os.getuid() and pid != os.getpid()]
    kinds = (kind for pid in others for kind, _ in open_names(PROC, pid))
    return not others or "cwd" in kinds


def has_room() -> bool:
    """Whether this user can start one more program. Only the system knows it, so one starts."""
    try:
        subprocess.run(["true"], env=SMALL_ENV, stdin=subprocess.DEVNULL, check=False)
    except OSError:
        return False
    return True


def boot_id() -> str | None:
    """A name that the system gives to the time since its last start, or None when it has none."""
    return boot_name(PROC) or None


def same_start(left: int | None, right: int | None) -> bool:
    return left is not None and right is not None and abs(left - right) <= SAME_START_S


def with_children(pids: Iterable[int], table: Table) -> set[int]:
    """These processes and everything that they and their children started."""
    members = set(pids)
    while children := {p.pid for p in table.values() if p.parent in members} - members:
        members |= children
    return members


@dataclass
class Family:
    """Follows a program and everything it starts, also what leaves its group. It holds only until
    somebody waits for the program: then its number may be that of another group."""

    leader: int
    seen: dict[int, int] = field(default_factory=dict)
    peak_kb: int | None = None

    def look(self, table: Table) -> list[Process]:
        """The live members now. New children are remembered with their start time."""
        members = with_children(
            (p.pid for p in table.values() if p.group == self.leader or self._known(p)), table
        )
        for pid in members:
            self.seen.setdefault(pid, table[pid].started)
        if members:
            memory = sum(table[pid].memory_kb for pid in members)
            self.peak_kb = max(self.peak_kb or 0, memory)
        return [table[pid] for pid in sorted(members)]

    def _known(self, process: Process) -> bool:
        return same_start(self.seen.get(process.pid), process.started)


def signal_group(group: int, sig: int) -> bool:
    """Signal a group. False when it is gone. On macOS a group that only has ended processes
    answers "not permitted", so that answer means gone or not ours, and nothing is done."""
    try:
        os.killpg(group, sig)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def _alive(processes: Iterable[Process], table: Table) -> list[Process]:
    return [
        process
        for process in processes
        if process.pid in table and same_start(table[process.pid].started, process.started)
    ]


def has_ended(child: int) -> bool:
    """Whether a child of this program has ended. This does not wait for it, so it keeps its
    number, and that of its group, and the system gives them to nobody else."""
    found = state_and_start(PROC, child)
    return found is not None and found[0]


def _signal(process: Process, sig: int) -> None:
    """Signal one process, if its number still belongs to it at this moment."""
    now = state_and_start(PROC, process.pid)
    if now is not None and same_start(now[1], process.started):
        # It may end by itself right now. Whoever called looks again.
        with suppress(ProcessLookupError, PermissionError):
            os.kill(process.pid, sig)


def freeze(who: Callable[[], Iterable[Process]]) -> None:
    """Make all of them stand still until nobody new comes. So they can be counted, and they start
    nothing more while they are stopped. Each stands still as soon as `who` names it: one that goes
    on in a new process again and again is gone a moment later."""
    still: set[int] = set()
    for _ in range(FREEZE_ROUNDS):
        before = len(still)
        for process in who():
            if process.pid not in still:
                still.add(process.pid)
                _signal(process, signal.SIGSTOP)
        if len(still) == before:
            return


def stop(processes: Iterable[Process], grace_s: float) -> list[Process]:
    """SIGTERM, the grace time, then SIGKILL, to processes that are proven to be ours. The start
    time is compared again right before each signal. Returns what is still alive after that."""
    left = _alive(processes, process_table())
    for sig, wait_s in ((signal.SIGTERM, grace_s), (signal.SIGKILL, KILL_WAIT_S)):
        for process in left:
            _signal(process, sig)
        end = time.monotonic() + wait_s
        while left := _alive(left, process_table()):
            if time.monotonic() >= end:
                break
            time.sleep(POLL_S)
        if not left:
            return []
    return left


def describe(processes: Iterable[Process]) -> str:
    """Numbers only: a command line could hold a secret."""
    return ", ".join(str(process.pid) for process in processes)
