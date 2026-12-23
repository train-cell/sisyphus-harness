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
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import IO

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.processes import (
    POLL_S,
    Family,
    Identity,
    Process,
    boot_id,
    find_marked,
    process_table,
    signal_group,
    stop,
)

SAMPLE_S = 0.25
# A child that is just ending when its parent has ended is no leftover.
SETTLE_S = 1.0
FEED_WAIT_S = 5.0
# Below this the runner cannot write its own record any more.
MIN_FREE_BYTES = 256 << 20

DEADLINE, OUTPUT, DISK = "deadline", "output", "disk"


@dataclass(frozen=True)
class RunResult:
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


def disk_is_low(folder: Path) -> bool:
    return shutil.disk_usage(folder).free < MIN_FREE_BYTES


def _size(handle: IO[bytes]) -> int:
    return os.fstat(handle.fileno()).st_size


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
    logs: tuple[IO[bytes], IO[bytes]],
    *,
    folder: Path,
    deadline: float,
    output_limit: int,
) -> str | None:
    """Wait for the end of the program. Returns why it must be stopped, or None when it ended."""
    next_sample = 0.0
    while proc.poll() is None:
        now = time.monotonic()
        if now >= deadline:
            return DEADLINE
        if max(_size(log) for log in logs) > output_limit:
            return OUTPUT
        if now >= next_sample:
            next_sample = now + SAMPLE_S
            family.look(process_table())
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
        if not family.look(process_table()):
            break
        time.sleep(POLL_S)
    signal_group(proc.pid, signal.SIGKILL)
    if proc.poll() is None:
        proc.kill()
    proc.wait()
    left: list[Process] = []
    for _ in range(3):  # a member may start another one while the first ones are stopped
        members = family.look(process_table())
        if not members:
            return []
        left = stop(members, 0.0)
    return left


def _settled(family: Family) -> list[Process]:
    """What of the family is alive after its first program ended and had a moment to clean up."""
    end = time.monotonic() + SETTLE_S
    while members := family.look(process_table()):
        if time.monotonic() >= end:
            break
        time.sleep(POLL_S)
    return members


def _head(handle: IO[bytes], limit: int) -> bytes:
    """The first bytes of a log. The file itself is cut to the limit too."""
    if _size(handle) > limit:
        os.ftruncate(handle.fileno(), limit)
    handle.seek(0)
    return handle.read(limit)


def run_bounded(
    argv: list[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    deadline_s: float,
    grace_s: float,
    output_limit: int,
    log_dir: Path,
    stdin_text: str | None,
    mark: str,
    on_start: Callable[[Identity], None] | None = None,
) -> RunResult:
    """Run one command. Its output is cut to the limit. `mark` is the random name that stands in
    the environment of the program; it finds a child that left the group unseen.

    `on_start` gets the identity of the group at once, so that a caller can record it."""
    if not argv or not argv[0]:
        raise ArenaError("ERR_ARM_COMMAND", "the command is empty")
    log_dir.mkdir(parents=True, exist_ok=True)
    refused: list[bool] = []
    since = int(time.time())
    began = time.monotonic()
    with (log_dir / "stdout").open("w+b") as out, (log_dir / "stderr").open("w+b") as err:
        try:
            proc = subprocess.Popen(
                argv,
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                stdout=out,
                stderr=err,
                start_new_session=True,
            )
        except (OSError, ValueError) as error:
            # ValueError: a zero byte in an argument, for example in the prompt.
            raise ArenaError("ERR_ARM_START", f"could not start the program: {error}") from None
        family = Family(proc.pid)
        stopped = False
        try:
            leader = next((p for p in family.look(process_table()) if p.pid == proc.pid), None)
            if on_start is not None:
                started = leader.started if leader is not None else None
                on_start(Identity(proc.pid, started, boot_id()))
            feeder = None
            if stdin_text is not None:
                feeder = threading.Thread(
                    target=_feed, args=(proc, stdin_text, refused), daemon=True
                )
                feeder.start()
            reason = _watch(
                proc,
                family,
                (out, err),
                folder=log_dir,
                deadline=began + deadline_s,
                output_limit=output_limit,
            )
            seconds = time.monotonic() - began
            grace = grace_s if reason in (None, DEADLINE) else 0.0
            leftovers = _settled(family) if reason is None else []
            not_stopped: list[Process] = []
            if reason is not None or leftovers:
                not_stopped = _stop_family(proc, family, grace)
            # A child that left the group before anybody looked is found by its mark only.
            marked = find_marked(process_table(), mark, since)
            not_stopped += stop(marked.ours, grace)
            if reason is None:
                leftovers += marked.ours
            stopped = True
        finally:
            if not stopped:
                _stop_family(proc, family, 0)
                stop(find_marked(process_table(), mark, since).ours, 0)
        # The arm may have written too much before the loop looked, or after it exited.
        exceeded = max(_size(out), _size(err)) > output_limit
        # Read through the open files: the arm could have put a link in the place of a log.
        stdout, stderr = _head(out, output_limit), _head(err, output_limit)
    if feeder is not None:
        feeder.join(timeout=FEED_WAIT_S)
    return RunResult(
        exit_code=proc.returncode,
        stdout=stdout,
        stderr=stderr,
        timed_out=reason == DEADLINE,
        output_exceeded=exceeded or reason == OUTPUT,
        disk_low=reason == DISK,
        leftovers=tuple(leftovers),
        not_proven=marked.suspected,
        not_stopped=tuple(not_stopped),
        stdin_refused=bool(refused),
        seconds=seconds,
        peak_memory_bytes=None if family.peak_kb is None else family.peak_kb * 1024,
    )
