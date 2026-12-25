"""What an attempt left running, and what of it is proven to be ours.

A process is ours only when one of these holds:

- it was seen as a child of the program that this run started, and it still has its start time;
- it is in the group whose first process has the recorded start time, in the same system boot;
- its environment holds the random name of the attempt folder, which only our programs get;
- it began during the attempt and still has the output of our program open.

Everything else is reported and left alone, also when its current folder is the attempt folder:
a person may have opened a shell there to look.

Which processes began during an attempt follows from the list that was made right before it, and
not from the clock: somebody may set the clock while an arm works.
"""

from __future__ import annotations

import os
from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path

from harness_eval.arena import processes
from harness_eval.arena.isolate import RunPlace
from harness_eval.arena.processes import (
    Identity,
    Process,
    Table,
    ask,
    boot_id,
    describe,
    process_table,
    same_start,
    stop,
    with_children,
)

NOT_PROVEN = (
    "ERR_LEFTOVER_NOT_PROVEN: these processes have a recorded number or stand in the attempt "
    "folder, but nothing proves that they are ours, so they were not stopped"
)
# Programs of macOS that look at every new file, such as the search index, run as this user too.
SYSTEM_PROGRAMS = "/System/"


def _with_mark_in_environment(pids: Collection[int], mark: str) -> set[int]:
    """The processes whose environment holds the mark. Nothing of an environment is kept."""
    if processes.PROC.is_dir():
        found: set[int] = set()
        for pid in pids:
            try:
                raw = (processes.PROC / str(pid) / "environ").read_bytes()
            except OSError:
                # intentionally ignored: it ended or belongs to another user, so nothing is proven
                continue
            if mark.encode() in raw:
                found.add(pid)
        return found
    if not pids:
        return set()
    # One look at all of them says which ones are worth a closer one. Each look starts a program.
    listing = ask(["ps", "-Eww", "-o", "pid=,command=", "-p", ",".join(map(str, pids))])
    lines = [line.split(maxsplit=1)[0] for line in listing.split("\n") if mark in line]
    return {int(pid) for pid in lines if pid.isdigit() and _shows_mark(int(pid), mark)}


def _shows_mark(pid: int, mark: str) -> bool:
    """The arguments come first and could name the folder too, for example in `ls <folder>` of a
    person. Only what stands after them is the environment."""
    arguments = ask(["ps", "-ww", "-o", "command=", "-p", str(pid)]).rstrip()
    whole = ask(["ps", "-Eww", "-o", "command=", "-p", str(pid)])
    return whole.startswith(arguments) and mark in whole.removeprefix(arguments)


@dataclass
class _Touching:
    """`standing`: the current folder is below the attempt folder. `using`: the program file or
    an open file is. `holding`: one of our pipes is open."""

    standing: set[int] = field(default_factory=set)
    using: set[int] = field(default_factory=set)
    holding: set[int] = field(default_factory=set)

    def add(self, pid: int, kind: str, name: str, mark: str, pipes: Collection[str]) -> None:
        if name in pipes:
            self.holding.add(pid)
        elif mark in name:
            (self.standing if kind == "cwd" else self.using).add(pid)


def _touching(pids: Collection[int], mark: str, pipes: Collection[int]) -> _Touching:
    """What these processes have open."""
    found = _Touching()
    if processes.PROC.is_dir():
        names = {f"pipe:[{number}]" for number in pipes}
        for pid in pids:
            place = processes.PROC / str(pid)
            for link in (place / "cwd", place / "exe", *_listed(place / "fd")):
                try:
                    found.add(pid, link.name, link.readlink().as_posix(), mark, names)
                except OSError:
                    # intentionally ignored: it ended or belongs to another user
                    continue
        return found
    if not pids:
        return found
    # `-nP`: no question to the network about an address or a port.
    listing = ask(["lsof", "-nPw", "-a", "-p", ",".join(map(str, pids)), "-Fpfn"])
    names = {f"->0x{number:x}" for number in pipes}
    pid, kind, program = 0, "", ""
    for line in listing.split("\n"):
        what, value = line[:1], line[1:]
        if what == "p" and value.isdigit():
            pid, program = int(value), ""
        elif what == "f":
            kind = value
        elif what == "n":
            program = program or (value if kind == "txt" else "")
            if kind == "cwd" or not program.startswith(SYSTEM_PROGRAMS):
                found.add(pid, kind, value, mark, names)
    return found


def _listed(folder: Path) -> list[Path]:
    try:
        return list(folder.iterdir())
    except OSError:
        return []


@dataclass(frozen=True)
class Marked:
    """Processes that have to do with an attempt: proven ours, or only in its folder."""

    ours: tuple[Process, ...]
    suspected: tuple[Process, ...]


def find_marked(
    table: Table, mark: str, known: Table | None = None, pipes: Collection[int] = ()
) -> Marked:
    """Look for processes of this user that belong to the mark. `known` is the list from before
    the program began: what is in there is older. Without it everything is looked at. `pipes` are
    the numbers of outputs that somebody still holds."""
    me = os.getuid()
    before = known or {}
    new = [
        process
        for pid, process in table.items()
        if process.user == me and pid != os.getpid()
        if pid not in before or not same_start(before[pid].started, process.started)
    ]
    everyone = [process.pid for process in new]
    orphans = {item.pid for item in new if item.parent <= 1 or item.parent not in table}
    touching = _touching(everyone, mark, pipes)
    if processes.PROC.is_dir():
        # A lost child does not always go to process 1 here: a session has its own caretaker.
        proven = _with_mark_in_environment(everyone, mark)
        orphans = set(everyone)
    else:
        # Only a lost child can have left our tree unseen.
        proven = _with_mark_in_environment(orphans | touching.standing | touching.using, mark)
    ours = proven | touching.holding
    suspected = (touching.standing | (touching.using & orphans)) - ours
    return Marked(
        tuple(process for process in new if process.pid in ours),
        tuple(process for process in new if process.pid in suspected),
    )


def programs_in(folder: Path, known: Table) -> tuple[Process, ...]:
    """The processes of this user that began after `known` was written and whose own program file
    lies in this folder. Only for a folder that the caller has made under a random name and has
    filled itself: then nobody else starts a program from there, and this proves that it is ours.

    macOS knows a file with two names by any of them. So a program that somebody has started under
    its other name, outside of the folder, could look like one from inside: it proves nothing."""
    me, table = os.getuid(), process_table()
    new = {
        pid: process
        for pid, process in table.items()
        if process.user == me and pid != os.getpid()
        if pid not in known or not same_start(known[pid].started, process.started)
    }
    inside = f"{folder.resolve()}{os.sep}"
    programs = _program_files(new)
    return tuple(
        new[pid]
        for pid, name in programs.items()
        if name.startswith(inside) and _has_one_name(name)
    )


def _has_one_name(path: str) -> bool:
    try:
        return os.lstat(path).st_nlink == 1
    except OSError:
        return False


def _program_files(pids: Collection[int]) -> dict[int, str]:
    if processes.PROC.is_dir():
        found: dict[int, str] = {}
        for pid in pids:
            try:
                found[pid] = (processes.PROC / str(pid) / "exe").readlink().as_posix()
            except OSError:
                # intentionally ignored: it ended or belongs to another user, so nothing is proven
                continue
        return found
    if not pids:
        return {}
    listing = ask(["lsof", "-nPw", "-a", "-d", "txt", "-p", ",".join(map(str, pids)), "-Fpn"])
    pid, first = 0, dict[int, str]()
    for line in listing.split("\n"):
        if line[:1] == "p" and line[1:].isdigit():
            pid = int(line[1:])
        elif line[:1] == "n":
            # The program comes first, and after it the libraries that it has loaded.
            first.setdefault(pid, line[1:])
    return first


def _sort(groups: list[Identity], mark: str) -> tuple[list[Process], list[Process]]:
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
    marked = find_marked(table, mark)
    ours.update((process.pid, process) for process in marked.ours)
    doubtful.update((process.pid, process) for process in marked.suspected)
    # Judged code can take the mark out of its environment, but not change who started it.
    ours = {pid: table[pid] for pid in sorted(with_children(ours, table))}
    return list(ours.values()), [item for pid, item in doubtful.items() if pid not in ours]


def stop_recorded(groups: list[Identity], mark: str, grace_s: float) -> list[str]:
    """Stop what a runner that died left behind, as far as it is proven to be ours. Returns the
    incidents: what was stopped, and what was left alone because nothing proves it."""
    stopped: list[Process] = []
    ours, doubtful = _sort(groups, mark)
    # A program that is being stopped may start another one, so look again a few times.
    for _ in range(3):
        if not ours:
            break
        stop(ours, grace_s)
        stopped += ours
        ours, doubtful = _sort(groups, mark)
    incidents: list[str] = []
    if stopped:
        incidents.append(f"processes of the interrupted attempt were stopped: {describe(stopped)}")
    if ours:
        incidents.append(f"ERR_NOT_STOPPED: still alive after SIGKILL: {describe(ours)}")
    if doubtful:
        incidents.append(f"{NOT_PROVEN}: {describe(doubtful)}")
    return incidents


def stop_left_in(place: RunPlace, grace_s: float) -> list[str]:
    """Stop what a runner that was killed left running in the folder of a run. A run that ended in
    order has no folder any more."""
    return stop_recorded([], place.mark, grace_s) if place.folders() else []
