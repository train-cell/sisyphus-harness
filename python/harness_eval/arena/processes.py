"""The processes of an attempt: which exist, which are proven to be ours, and how they are stopped.

A number alone proves nothing: the system gives the number of a process or a group to another
program later. So a process is ours only when one of these holds:

- it was seen as a child of the program that this run started, and it still has its start time;
- it is in the group whose first process has the recorded start time, in the same system boot;
- its environment holds the random name of the attempt folder, which only our programs get.

Everything else is reported and left alone, also when its current folder is the attempt folder:
a person may have opened a shell there to look.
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

from harness_eval.arena.errors import ArenaError

POLL_S = 0.02
KILL_WAIT_S = 5.0
TOOL_TIMEOUT_S = 20.0
TOOL_ENV = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C", "TZ": "UTC"}
PROC = Path("/proc")
# The clock that a system derives a start time from can move by a second between two looks.
SAME_START_S = 1
NOT_PROVEN = (
    "ERR_LEFTOVER_NOT_PROVEN: these processes have a recorded number or stand in the attempt "
    "folder, but nothing proves that they are ours, so they were not stopped"
)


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


def _tool(argv: list[str]) -> str:
    """The output of a system tool, or "" when it fails. No tool here changes anything."""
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
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return done.stdout


def process_table() -> Table:
    """Every live process. One that has ended and waits for its parent does not count."""
    table: Table = {}
    columns = "pid=,ppid=,pgid=,uid=,rss=,stat=,lstart="
    for line in _tool(["ps", "-A", "-o", columns]).split("\n"):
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
        raise ArenaError(
            "ERR_PROCESS_TABLE",
            "the list of processes cannot be read. On macOS `ps` does not start inside a sandbox "
            "whose profile does not let it out: start the runner outside of it",
        )
    return table


def boot_id() -> str | None:
    """A name that the system gives to the time since its last start, or None when it has none."""
    linux = PROC / "sys" / "kernel" / "random" / "boot_id"
    if linux.is_file():
        return linux.read_text(encoding="ascii").strip()
    return _tool(["sysctl", "-n", "kern.bootsessionuuid"]).strip() or None


def same_start(left: int | None, right: int | None) -> bool:
    return left is not None and right is not None and abs(left - right) <= SAME_START_S


def _with_mark_in_environment(pids: Iterable[int], mark: str) -> set[int]:
    """The processes whose environment holds the mark. Nothing of an environment is kept."""
    found: set[int] = set()
    for pid in pids:
        if PROC.is_dir():
            try:
                text = (PROC / str(pid) / "environ").read_bytes().decode("utf-8", "replace")
            except OSError:
                # intentionally ignored: it ended or belongs to another user, so nothing is proven
                continue
        else:
            # The arguments come first and could name the folder too, for example in `ls <folder>`
            # of a person. Only what stands after them is the environment.
            arguments = _tool(["ps", "-ww", "-o", "command=", "-p", str(pid)]).rstrip()
            whole = _tool(["ps", "-Eww", "-o", "command=", "-p", str(pid)])
            text = whole.removeprefix(arguments) if whole.startswith(arguments) else ""
        if mark in text:
            found.add(pid)
    return found


def _with_mark_in_folder(pids: list[int], mark: str) -> set[int]:
    """The processes whose current folder is below the attempt folder."""
    if PROC.is_dir():
        found: set[int] = set()
        for pid in pids:
            try:
                target = (PROC / str(pid) / "cwd").readlink().as_posix()
            except OSError:
                # intentionally ignored: it ended or belongs to another user, so nothing is proven
                continue
            if mark in target:
                found.add(pid)
        return found
    listing = _tool(["lsof", "-a", "-p", ",".join(map(str, pids)), "-d", "cwd", "-Fpn"])
    found = set()
    pid = 0
    for line in listing.split("\n"):
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
        elif line.startswith("n") and mark in line:
            found.add(pid)
    return found


@dataclass(frozen=True)
class Marked:
    """Processes that carry the mark: proven by the environment, or only standing in the folder."""

    ours: tuple[Process, ...]
    suspected: tuple[Process, ...]


def find_marked(table: Table, mark: str, since: int) -> Marked:
    """Look for processes of this user that began after `since` and carry the mark."""
    me = os.getuid()
    recent = [
        process
        for process in table.values()
        if process.user == me and process.started >= since - SAME_START_S
        if process.pid != os.getpid()
    ]
    if not recent:
        return Marked((), ())
    everyone = [process.pid for process in recent]
    standing = _with_mark_in_folder(everyone, mark)
    if PROC.is_dir():
        # A lost child does not always go to process 1 here: a session has its own caretaker.
        proven = _with_mark_in_environment(everyone, mark)
    else:
        # Each look costs a program start. Only a lost child can have left our tree unseen.
        orphans = [item.pid for item in recent if item.parent <= 1 or item.parent not in table]
        proven = _with_mark_in_environment({*orphans, *standing}, mark)
    return Marked(
        tuple(process for process in recent if process.pid in proven),
        tuple(process for process in recent if process.pid in standing - proven),
    )


def _with_children(pids: Iterable[int], table: Table) -> set[int]:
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
        members = _with_children(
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
    left = _alive(processes, process_table())
    for sig, wait_s in ((signal.SIGTERM, grace_s), (signal.SIGKILL, KILL_WAIT_S)):
        for process in left:
            try:
                os.kill(process.pid, sig)
            except (ProcessLookupError, PermissionError):
                # intentionally ignored: it ended by itself; the loop below looks again
                continue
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


def _sort(groups: list[Identity], mark: str, since: int) -> tuple[list[Process], list[Process]]:
    """What is alive now of the recorded groups and of the mark: proven ours, and not proven."""
    boot = boot_id()
    table = process_table()
    ours: dict[int, Process] = {}
    doubtful: dict[int, Process] = {}
    for identity in groups:
        members = [process for process in table.values() if process.group == identity.group]
        leader = table.get(identity.group)
        known = leader is not None and same_start(leader.started, identity.started)
        proven = known and boot is not None and boot == identity.boot
        (ours if proven else doubtful).update((process.pid, process) for process in members)
    marked = find_marked(table, mark, since)
    ours.update((process.pid, process) for process in marked.ours)
    doubtful.update((process.pid, process) for process in marked.suspected)
    # Judged code can take the mark out of its environment, but not change who started it.
    ours = {pid: table[pid] for pid in sorted(_with_children(ours, table))}
    return list(ours.values()), [item for pid, item in doubtful.items() if pid not in ours]


def stop_recorded(groups: list[Identity], mark: str, since: int, grace_s: float) -> list[str]:
    """Stop what a runner that died left behind, as far as it is proven to be ours. Returns the
    incidents: what was stopped, and what was left alone because nothing proves it."""
    stopped: list[Process] = []
    ours, doubtful = _sort(groups, mark, since)
    # A program that is being stopped may start another one, so look again a few times.
    for _ in range(3):
        if not ours:
            break
        stop(ours, grace_s)
        stopped += ours
        ours, doubtful = _sort(groups, mark, since)
    incidents: list[str] = []
    if stopped:
        incidents.append(f"processes of the interrupted attempt were stopped: {describe(stopped)}")
    if ours:
        incidents.append(f"ERR_NOT_STOPPED: still alive after SIGKILL: {describe(ours)}")
    if doubtful:
        incidents.append(f"{NOT_PROVEN}: {describe(doubtful)}")
    return incidents


def stop_left_in(folder: Path, grace_s: float) -> list[str]:
    """Stop what a runner that was killed left running in this folder, whose name is random. The
    programs began after the last change of the folder, which is the new folder of the program."""
    if not folder.is_dir():
        return []
    return stop_recorded([], folder.name, int(folder.stat().st_mtime), grace_s)
