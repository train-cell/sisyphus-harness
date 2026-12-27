"""What an attempt left running, and what of it is proven to be ours.

A process is ours only when one of these holds:

- it was seen as a child of the program that this run started, and it still has its start time;
- it is in the group whose first process has the recorded start time, in the same system boot;
- a variable that we give our programs, such as its HOME, holds the random name of the attempt
  folder;
- it began during the attempt and still has the output of our program open.

Everything else is reported and left alone, also when its current folder is the attempt folder:
a person may have opened a shell there to look.

Which processes began during an attempt follows from the list that was made right before it, and
not from the clock: somebody may set the clock while an arm works.
"""

from __future__ import annotations

import os
from collections.abc import Collection, Iterator
from dataclasses import dataclass, field

from harness_eval.arena import processes
from harness_eval.arena.bare_table import is_in_environment, open_names
from harness_eval.arena.isolate import RunPlace
from harness_eval.arena.processes import (
    Identity,
    Process,
    Table,
    boot_id,
    describe,
    freeze,
    has_room,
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
# Every mark is a random name. A short one would stand in the HOME of the person's own programs.
SHORTEST_MARK = 32
# A program that is being stopped may start another one, so look again a few times.
ROUNDS = 3


@dataclass
class _Touching:
    """`standing`: the current folder is below the attempt folder. `using`: the program file or
    an open file is. `holding`: one of our pipes is open."""

    standing: set[int] = field(default_factory=set)
    using: set[int] = field(default_factory=set)
    holding: set[int] = field(default_factory=set)


def _touching(pids: Collection[int], mark: str, pipes: Collection[int]) -> _Touching:
    """What these processes have open."""
    found = _Touching()
    ours = {("pipe", str(number)) for number in pipes}
    for pid in pids:
        names = set(open_names(processes.PROC, pid))
        if names & ours:
            found.holding.add(pid)
        marked = {kind for kind, name in names if kind != "pipe" and mark in name}
        if "cwd" in marked:
            found.standing.add(pid)
        elif marked and not any(
            kind == "program" and name.startswith(SYSTEM_PROGRAMS) for kind, name in names
        ):
            found.using.add(pid)
    return found


@dataclass(frozen=True)
class Marked:
    """Processes that have to do with an attempt: proven ours, or only in its folder."""

    ours: tuple[Process, ...]
    suspected: tuple[Process, ...]


def _new(table: Table, known: Table | None) -> list[Process]:
    """The processes of this user that are not in the list from before."""
    me, before = os.getuid(), known or {}
    return [
        process
        for pid, process in table.items()
        if process.user == me and pid != os.getpid()
        if pid not in before or not same_start(before[pid].started, process.started)
    ]


def _given_the_mark(pid: int, mark: str) -> bool:
    if len(mark) < SHORTEST_MARK:
        raise ValueError("this is no random name of ours, so it proves nothing")
    return is_in_environment(processes.PROC, pid, mark)


def proven(
    table: Table, mark: str, known: Table | None = None, pipes: Collection[int] = ()
) -> Iterator[Process]:
    """Those of `find_marked` that are ours, each at the moment when it is proven."""
    found: set[int] = set()
    for process in _new(table, known):
        if _given_the_mark(process.pid, mark) or (
            pipes and _touching([process.pid], mark, pipes).holding
        ):
            found.add(process.pid)
            yield process
    yield from (table[pid] for pid in _started_by(found, table) - found)


def _started_by(ours: set[int], table: Table) -> set[int]:
    """These and what they started. Judged code can take the mark out of its environment, but not
    change who started it."""
    return with_children(ours, table) - {os.getpid()}


def find_marked(
    table: Table, mark: str, known: Table | None = None, pipes: Collection[int] = ()
) -> Marked:
    """Look for processes of this user that belong to the mark. `known` is the list from before
    the program began: what is in there is older. Without it everything is looked at. `pipes` are
    the numbers of outputs that somebody still holds. What one of ours has started is ours too."""
    new = _new(table, known)
    # The environment first, because some are gone a moment later.
    given = {process.pid for process in new if _given_the_mark(process.pid, mark)}
    everyone = [process.pid for process in new]
    orphans = {item.pid for item in new if item.parent <= 1 or item.parent not in table}
    if processes.PROC.is_dir():
        # A lost child does not always go to process 1 here: a session has its own caretaker.
        orphans = set(everyone)
    touching = _touching(everyone, mark, pipes)
    ours = _started_by(given | touching.holding, table)
    suspected = (touching.standing | (touching.using & orphans)) - ours
    return Marked(
        tuple(table[pid] for pid in sorted(ours)),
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
        recorded = known and boot is not None and boot == identity.boot
        (ours if recorded else doubtful).update((process.pid, process) for process in members)
    marked = find_marked(table, mark)
    ours.update((process.pid, process) for process in marked.ours)
    doubtful.update((process.pid, process) for process in marked.suspected)
    ours = {pid: table[pid] for pid in sorted(_started_by(set(ours), table))}
    return list(ours.values()), [item for pid, item in doubtful.items() if pid not in ours]


def stop_recorded(groups: list[Identity], mark: str, grace_s: float) -> list[str]:
    """Stop what a runner that died left behind, as far as it is proven to be ours. Returns the
    incidents: what was stopped, and what was left alone because nothing proves it."""
    stopped: list[Process] = []
    ours, doubtful = _sort(groups, mark)
    for number in range(ROUNDS):
        if not ours:
            break
        # One that takes every place, or goes on in new processes, is not stopped one by one.
        if number > 0 or not has_room():
            freeze(lambda: _sort(groups, mark)[0])
            (ours, doubtful), grace_s = _sort(groups, mark), 0.0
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
