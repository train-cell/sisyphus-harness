"""Runs one program with a deadline and bounded output, and leaves nothing of it behind.

The program gets its own session and process group. Past the deadline the group gets SIGTERM, a
grace time and SIGKILL. A program that floods its output or fills the disk gets no grace time,
because it would use it to write more. Whatever happens here, also Ctrl-C, ends with the program
stopped.
"""

from __future__ import annotations

import shutil
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Collection, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.errors import (
    NO_PROCESS_TABLE,
    ArenaError,
    NotStartedError,
    of_the_machine,
)
from harness_eval.arena.leftovers import ROUNDS, find_marked, proven
from harness_eval.arena.processes import (
    KILL_WAIT_S,
    POLL_S,
    Family,
    Identity,
    Process,
    Table,
    boot_id,
    freeze,
    has_ended,
    has_room,
    process_table,
    signal_group,
    stop,
)
from harness_eval.arena.streams import Stream, start

SAMPLE_S = 0.25
# A child that is just ending when its parent has ended is no leftover.
SETTLE_S = 1.0
FEED_WAIT_S = 5.0
# Below this the runner cannot write its own record any more.
MIN_FREE_BYTES = 256 << 20
# So many looks one after the other found no room for another process of this user. It is the doing
# of a program that has many itself.
CROWDED_LOOKS = 10
MANY_PROCESSES = 200

DEADLINE, OUTPUT, DISK, CROWD = "deadline", "output", "disk", "crowd"


@dataclass(frozen=True)
class RunResult:
    """`output_held` means that somebody still had the output of the program after all of its
    processes that we know were gone. `too_many` means that it left us no process to look.
    `disk_freed` is what the full disk got back when the program was gone: a file that was removed
    while it was open takes room, and no folder shows it."""

    exit_code: int | None
    stdout: bytes
    stderr: bytes
    timed_out: bool
    output_exceeded: bool
    disk_low: bool
    leftovers: tuple[Process, ...]
    not_proven: tuple[Process, ...]
    not_stopped: tuple[Process, ...]
    stdin_refused: bool
    seconds: float
    peak_memory_bytes: int | None
    output_held: bool = False
    too_many: bool = False
    disk_freed: int = 0


def free_bytes(folder: Path) -> int | None:
    """An arm may have removed or shut the folder. The one above it is on the same disk."""
    for place in (folder, *folder.parents):
        with suppress(OSError):
            return shutil.disk_usage(place).free
    return None


def disk_is_low(folder: Path) -> bool:
    free = free_bytes(folder)
    return free is not None and free < MIN_FREE_BYTES


def _feed(proc: subprocess.Popen[bytes], text: str, refused: list[bool]) -> None:
    """Write the prompt to stdin. An arm that stops reading closes the pipe; that is recorded."""
    assert proc.stdin is not None
    try:
        proc.stdin.write(text.encode("utf-8"))
        proc.stdin.close()
    except OSError:
        refused.append(True)


def _watch(
    proc: subprocess.Popen[bytes],
    family: Family,
    streams: tuple[Stream, Stream],
    *,
    folder: Path,
    deadline: float,
) -> str | None:
    """Look until the program ends. Returns why it must be stopped, or None when it ended."""
    next_sample = 0.0
    crowded = 0
    while not has_ended(proc.pid):
        now = time.monotonic()
        if now >= deadline:
            return DEADLINE
        if any(stream.exceeded for stream in streams):
            return OUTPUT
        if now >= next_sample:
            next_sample = now + SAMPLE_S
            family.look(process_table())
            crowded = 0 if has_room() else crowded + 1
            if crowded == CROWDED_LOOKS:
                return CROWD
            if disk_is_low(folder):
                return DISK
        time.sleep(POLL_S)
    return None


def _stop_family(proc: subprocess.Popen[bytes], family: Family, grace_s: float) -> list[Process]:
    """Stop the group, and every member of the family that left it. Returns what would not end.
    Nobody has waited for the program yet, so the number of the group is still ours."""
    signal_group(proc.pid, signal.SIGTERM if grace_s > 0 else signal.SIGKILL)
    end = time.monotonic() + grace_s
    while time.monotonic() < end:
        if not family.look(process_table()):
            break
        time.sleep(POLL_S)
    signal_group(proc.pid, signal.SIGKILL)
    end = time.monotonic() + KILL_WAIT_S
    while not has_ended(proc.pid) and time.monotonic() < end:
        time.sleep(POLL_S)
    for _ in range(ROUNDS):
        if not family.look(process_table()):
            return []
        # A child of one that has just ended has no parent any more, and nobody would know it.
        freeze(lambda: family.look(process_table()))
        stop(family.look(process_table()), 0.0)
    return family.look(process_table())


@dataclass(frozen=True)
class _Lost:
    """`ours` were found and told to end, `left` are those of them that live, and new ones that came
    again and again. `suspected` are not proven to be ours, so they were left alone."""

    ours: dict[int, Process]
    left: list[Process]
    suspected: tuple[Process, ...]


def _stop_lost(mark: str, known: Table, pipes: Collection[int], grace_s: float) -> _Lost:
    """Stop what belongs to the attempt and was never seen as a child of its program."""
    ours: dict[int, Process] = {}
    left: list[Process] = []
    found = find_marked(process_table(), mark, known, pipes)
    for number in range(ROUNDS):
        if not found.ours:
            break
        # One that takes every place, or goes on in new processes, is not stopped one by one.
        if number > 0 or not has_room():
            freeze(lambda: proven(process_table(), mark, known, pipes))
            found, grace_s = find_marked(process_table(), mark, known, pipes), 0.0
        ours |= {process.pid: process for process in found.ours}
        left = stop(found.ours, grace_s)
        found = find_marked(process_table(), mark, known, pipes)
    left += [process for process in found.ours if process.pid not in {one.pid for one in left}]
    return _Lost(ours, left, found.suspected)


def _settled(family: Family) -> list[Process]:
    """What of the family is alive after its first program ended and had a moment to clean up."""
    end = time.monotonic() + SETTLE_S
    while members := family.look(process_table()):
        if time.monotonic() >= end:
            break
        time.sleep(POLL_S)
    return members


def _start(
    argv: list[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    has_input: bool,
    pass_fds: Sequence[int],
) -> subprocess.Popen[bytes]:
    if signal.getsignal(signal.SIGCHLD) is signal.SIG_IGN:
        # Then the system waits for each program itself, and gives its number away at once.
        raise NotStartedError("this runner was started so that nobody tells it how a program ends")
    try:
        return subprocess.Popen(
            argv,
            cwd=cwd,
            env=dict(env),
            stdin=subprocess.PIPE if has_input else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
            pass_fds=pass_fds,
        )
    except (MemoryError, OSError, ValueError) as error:
        # ValueError: a zero byte in an argument, for example in the prompt.
        if of_the_machine(error) or str(getattr(error, "filename", None)) == str(cwd):
            why = str(error) or type(error).__name__  # a MemoryError has no words of its own
            raise NotStartedError(f"could not start the program: {why}") from error
        raise ArenaError("ERR_ARM_START", f"could not start the program: {error}") from None


def _known_before() -> Table:
    try:
        return process_table()
    except ArenaError as error:
        raise NotStartedError(str(error)) from error


def _given_back(folder: Path, before: int) -> int:
    """How much more is free than `before`, after the moment that the system needs for it."""
    time.sleep(SETTLE_S)
    return max(0, (free_bytes(folder) or 0) - before)


def _wait_for(proc: subprocess.Popen[bytes]) -> None:
    """The last step: from here on the system may give the number of the program, which is that of
    its group too, to somebody else."""
    with suppress(subprocess.TimeoutExpired):
        proc.wait(timeout=KILL_WAIT_S)


def _held(streams: tuple[Stream, Stream]) -> set[int]:
    """The outputs that somebody still holds, although everybody we know is gone."""
    return {stream.number for stream in streams if not stream.ended(SETTLE_S)}


def run_bounded(
    argv: list[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    deadline_s: float,
    grace_s: float,
    output_limit: int,
    copy_dir: Path | None,
    stdin_text: str | None,
    mark: str,
    on_start: Callable[[Identity], None] | None = None,
    pass_fds: Sequence[int] = (),
) -> RunResult:
    """Run one command. Its output is cut to the limit, and a copy of it goes to `copy_dir` while
    it runs. `mark` is the random name that stands in the environment of the program; it finds a
    child that left the group unseen.

    `on_start` gets the identity of the group at once, so that a caller can record it. `pass_fds`
    are pipes of the caller that the program gets too, and the caller closes its own copies. Raises
    NotStartedError when the program never ran and the machine is the reason."""
    if not argv or not argv[0]:
        raise ArenaError("ERR_ARM_COMMAND", "the command is empty")
    refused: list[bool] = []
    known = _known_before()
    began = time.monotonic()
    has_input = stdin_text is not None
    proc = _start(argv, cwd=cwd, env=env, has_input=has_input, pass_fds=pass_fds)
    family = Family(proc.pid)
    opened: list[Stream] = []
    stopped = False
    try:
        for name, source in (("stdout", proc.stdout), ("stderr", proc.stderr)):
            assert source is not None
            copy = None if copy_dir is None else copy_dir / name
            opened.append(Stream(source, output_limit, copy))
        streams = (opened[0], opened[1])
        leader = next((p for p in family.look(process_table()) if p.pid == proc.pid), None)
        if on_start is not None:
            started = leader.started if leader is not None else None
            on_start(Identity(proc.pid, started, boot_id()))
        feeder = None
        if stdin_text is not None:
            feeder = threading.Thread(target=_feed, args=(proc, stdin_text, refused), daemon=True)
            start(feeder)
        reason = _watch(proc, family, streams, folder=cwd, deadline=began + deadline_s)
        seconds = time.monotonic() - began
        free = free_bytes(cwd) if reason == DISK else None
        grace = grace_s if reason in (None, DEADLINE) else 0.0
        leftovers = _settled(family) if reason is None else []
        not_stopped: list[Process] = []
        at_once: set[int] = set()
        if reason == CROWD:
            signal_group(proc.pid, signal.SIGSTOP)
            freeze(lambda: family.look(process_table()))
            # Those that it had one after the other took no place from anybody.
            at_once = {process.pid for process in family.look(process_table())}
        if reason is not None or leftovers:
            not_stopped = _stop_family(proc, family, grace)
        # A child that left the group before anybody looked is found by its mark, or because it
        # still has our pipe.
        held = _held(streams)
        lost = _stop_lost(mark, known, held, grace)
        not_stopped += lost.left
        if reason is None:
            leftovers += lost.ours.values()
        stopped = True
        still_held = bool(held) and bool(_held(streams))
    finally:
        try:
            if not stopped:
                _stop_family(proc, family, 0)
                _stop_lost(mark, known, {stream.number for stream in opened}, 0)
        finally:
            for stream in opened:
                stream.close()
            _wait_for(proc)
    if feeder is not None:
        feeder.join(timeout=FEED_WAIT_S)
    if reason == CROWD and len(at_once | lost.ours.keys()) < MANY_PROCESSES:
        raise ArenaError(NO_PROCESS_TABLE, "somebody else left no room for another process")
    return RunResult(
        exit_code=proc.returncode,
        stdout=streams[0].content,
        stderr=streams[1].content,
        timed_out=reason == DEADLINE,
        # The arm may have written too much before the loop looked, or right before its end.
        output_exceeded=any(stream.exceeded for stream in streams),
        disk_low=reason == DISK,
        leftovers=tuple(leftovers),
        not_proven=lost.suspected,
        not_stopped=tuple(not_stopped),
        stdin_refused=bool(refused),
        seconds=seconds,
        peak_memory_bytes=None if family.peak_kb is None else family.peak_kb * 1024,
        output_held=still_held,
        too_many=reason == CROWD,
        disk_freed=0 if free is None else _given_back(cwd, free),
    )
