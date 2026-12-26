"""The processes of an attempt: which exist, who started them, and how they are stopped.

A number alone proves nothing: the system gives the number of a process or a group to another
program later. So the start time belongs to it, and it is compared again before each signal.
`leftovers.py` says when a process that nobody saw is ours.
"""

from __future__ import annotations

import calendar
import os
import signal
import subprocess
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

from harness_eval.arena.bare_table import rows
from harness_eval.arena.errors import NO_PROCESS_TABLE, ArenaError

POLL_S = 0.02
KILL_WAIT_S = 5.0
TOOL_TIMEOUT_S = 20.0
TOOL_ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "TZ": "UTC"}
PROC = Path("/proc")
# The clock that a system derives a start time from can move by a second between two looks.
SAME_START_S = 1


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


def ask(argv: list[str]) -> str:
    """The output of a system tool. No tool here changes anything. No answer is an error: nobody
    may read it as "there is nothing"."""
    try:
        done = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            errors="replace",
            env=TOOL_ENV,
            timeout=TOOL_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ArenaError(NO_PROCESS_TABLE, f"`{argv[0]}` gave no answer: {error}") from error
    return done.stdout


def run_tool(argv: list[str]) -> str:
    """The same for a caller that treats an empty answer as a failure itself."""
    try:
        return ask(argv)
    except ArenaError:
        return ""


def process_table() -> Table:
    """Every live process. One that has ended and waits for its parent does not count. A `ps` that
    could not start says why, for example that this user has no room for another process."""
    table: Table = {}
    columns = "pid=,ppid=,pgid=,uid=,rss=,stat=,lstart="
    try:
        listing = ask(["ps", "-A", "-o", columns])
    except ArenaError as error:
        if not isinstance(error.__cause__, PermissionError):
            raise
        raise ArenaError(
            NO_PROCESS_TABLE,
            "the list of processes cannot be read. On macOS `ps` does not start inside a sandbox "
            "whose profile does not let it out: start the runner outside of it",
        ) from error
    for line in listing.split("\n"):
        parts = line.split()
        if len(parts) != 11 or parts[5].startswith("Z"):
            continue
        try:
            moment = time.strptime(" ".join(parts[6:]), "%a %b %d %H:%M:%S %Y")
            pid, parent, group, user, memory = (int(part) for part in parts[:5])
        except ValueError:
            # intentionally ignored: a line in another form is not the row of a process
            continue
        table[pid] = Process(pid, parent, group, user, memory, calendar.timegm(moment))
    if not table:
        raise ArenaError(NO_PROCESS_TABLE, "`ps` has started, but it gave no list of processes")
    return table


def table_for_stopping() -> Table:
    """The list for a caller that has to stop somebody. When `ps` cannot start, for example because
    exactly those programs took every place, the system says what it can without it."""
    try:
        return process_table()
    except ArenaError:
        found = {row[0]: Process(*row[:4], memory_kb=0, started=row[4]) for row in rows(PROC)}
        if not found:
            raise
        return found


def boot_id() -> str | None:
    """A name that the system gives to the time since its last start, or None when it has none."""
    linux = PROC / "sys" / "kernel" / "random" / "boot_id"
    if linux.is_file():
        return linux.read_text(encoding="ascii").strip()
    return run_tool(["sysctl", "-n", "kern.bootsessionuuid"]).strip() or None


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
    """Follows a program and everything it starts, also what leaves its group."""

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


def stop(processes: Iterable[Process], grace_s: float) -> list[Process]:
    """SIGTERM, the grace time, then SIGKILL, to processes that are proven to be ours. The start
    time is compared again right before each signal. Returns what is still alive after that."""
    left = _alive(processes, table_for_stopping())
    for sig, wait_s in ((signal.SIGTERM, grace_s), (signal.SIGKILL, KILL_WAIT_S)):
        for process in left:
            try:
                os.kill(process.pid, sig)
            except (ProcessLookupError, PermissionError):
                # intentionally ignored: it ended by itself; the loop below looks again
                continue
        end = time.monotonic() + wait_s
        while left := _alive(left, table_for_stopping()):
            if time.monotonic() >= end:
                break
            time.sleep(POLL_S)
        if not left:
            return []
    return left


def describe(processes: Iterable[Process]) -> str:
    """Numbers only: a command line could hold a secret."""
    return ", ".join(str(process.pid) for process in processes)
