"""Runs one program with a deadline and bounded output, and leaves nothing of it behind.

The program gets its own session and process group. Past the deadline the group gets SIGTERM, a
grace time and SIGKILL. A program that floods its output or fills the disk gets no grace time,
because it would use it to write more. Whatever happens here, also Ctrl-C, ends with the program
stopped.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.errors import (
    NO_PROCESS_TABLE,
    ArenaError,
    NotStartedError,
    of_the_machine,
)
from harness_eval.arena.leftovers import find_marked
from harness_eval.arena.processes import (
    POLL_S,
    Family,
    Identity,
    Process,
    Table,
    boot_id,
    process_table,
    signal_group,
    stop,
    table_for_stopping,
)
from harness_eval.arena.streams import Stream, start

SAMPLE_S = 0.25
# A child that is just ending when its parent has ended is no leftover.
SETTLE_S = 1.0
FEED_WAIT_S = 5.0
# Below this the runner cannot write its own record any more.
MIN_FREE_BYTES = 256 << 20
# A program that takes every process of this user also takes the ones that we need to look. When
# its processes are stopped there is room again.
TABLE_TRIES, TABLE_WAIT_S = 10, 0.2
MANY_PROCESSES = 200
# How often to look for processes that were started while the others were told to stand still.
FREEZE_ROUNDS = 20

DEADLINE, OUTPUT, DISK, BLIND = "deadline", "output", "disk", "blind"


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


def _table() -> Table:
    """The list of processes, also when it takes a moment until the system can give it."""
    for _ in range(TABLE_TRIES - 1):
        with suppress(ArenaError):
            return process_table()
        time.sleep(TABLE_WAIT_S)
    return process_table()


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
    """Wait for the end of the program. Returns why it must be stopped, or None when it ended."""
    next_sample = 0.0
    blind = 0
    while proc.poll() is None:
        now = time.monotonic()
        if now >= deadline:
            return DEADLINE
        if any(stream.exceeded for stream in streams):
            return OUTPUT
        if now >= next_sample:
            next_sample = now + SAMPLE_S
            try:
                family.look(process_table())
                blind = 0
            except ArenaError:
                blind += 1
                if blind == TABLE_TRIES:
                    return BLIND
            if disk_is_low(folder):
                return DISK
        time.sleep(POLL_S)
    return None


def _stop_family(proc: subprocess.Popen[bytes], family: Family, grace_s: float) -> list[Process]:
    """Stop the group, and every member of the family that left it. Returns what would not end."""
    signal_group(proc.pid, signal.SIGTERM if grace_s > 0 else signal.SIGKILL)
    end = time.monotonic() + grace_s
    while time.monotonic() < end:
        proc.poll()
        if not family.look(table_for_stopping()):
            break
        time.sleep(POLL_S)
    signal_group(proc.pid, signal.SIGKILL)
    if proc.poll() is None:
        proc.kill()
    proc.wait()
    left: list[Process] = []
    for _ in range(3):  # a member may start another one while the first ones are stopped
        members = family.look(table_for_stopping())
        if not members:
            return []
        left = stop(members, 0.0)
    return left


def _freeze(proc: subprocess.Popen[bytes], family: Family) -> None:
    """Make the whole family stand still, also what left the group, until nobody new comes. So it
    can be counted, and it starts nothing more while it is stopped."""
    signal_group(proc.pid, signal.SIGSTOP)
    still: set[int] = set()
    for _ in range(FREEZE_ROUNDS):
        with suppress(ArenaError):
            new = [
                member for member in family.look(table_for_stopping()) if member.pid not in still
            ]
            if not new:
                return
            still |= {member.pid for member in new}
            for member in new:
                with suppress(ProcessLookupError, PermissionError):
                    os.kill(member.pid, signal.SIGSTOP)


def _settled(family: Family) -> list[Process]:
    """What of the family is alive after its first program ended and had a moment to clean up."""
    end = time.monotonic() + SETTLE_S
    while members := family.look(_table()):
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
        return _table()
    except ArenaError as error:
        raise NotStartedError(str(error)) from error


def _given_back(folder: Path, before: int) -> int:
    """How much more is free than `before`, after the moment that the system needs for it."""
    time.sleep(SETTLE_S)
    return max(0, (free_bytes(folder) or 0) - before)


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
        leader = next((p for p in family.look(_table()) if p.pid == proc.pid), None)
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
        if reason == BLIND:
            _freeze(proc, family)
        if reason is not None or leftovers:
            not_stopped = _stop_family(proc, family, grace)
        # A child that left the group before anybody looked is found by its mark, or because it
        # still has our pipe.
        held = _held(streams)
        marked = find_marked(_table(), mark, known, held)
        not_stopped += stop(marked.ours, grace)
        if reason is None:
            leftovers += marked.ours
        stopped = True
        still_held = bool(held) and bool(_held(streams))
    finally:
        try:
            if not stopped:
                _stop_family(proc, family, 0)
                stop(find_marked(_table(), mark, known).ours, 0)
        finally:
            for stream in opened:
                stream.close()
    if feeder is not None:
        feeder.join(timeout=FEED_WAIT_S)
    if reason == BLIND and len(family.seen) < MANY_PROCESSES:
        raise ArenaError(NO_PROCESS_TABLE, "the processes could not be read while the program ran")
    return RunResult(
        exit_code=proc.returncode,
        stdout=streams[0].content,
        stderr=streams[1].content,
        timed_out=reason == DEADLINE,
        # The arm may have written too much before the loop looked, or right before its end.
        output_exceeded=any(stream.exceeded for stream in streams),
        disk_low=reason == DISK,
        leftovers=tuple(leftovers),
        not_proven=marked.suspected,
        not_stopped=tuple(not_stopped),
        stdin_refused=bool(refused),
        seconds=seconds,
        peak_memory_bytes=None if family.peak_kb is None else family.peak_kb * 1024,
        output_held=still_held,
        too_many=reason == BLIND,
        disk_freed=0 if free is None else _given_back(cwd, free),
    )
