"""Who of a run is still there after it, on macOS.

A program can leave its parent, its group, its session and its environment behind. It cannot leave
its sandbox. So each run of the judge has two files of its own: its programs may write the first
and not the second. The system says that about every program, and only a program of this run gets
these two answers: a free one may write both, and one in another sandbox neither.

The kernel asks in the same way (`crates/harness-trust/src/sandbox/members.rs`), and its lessons
hold here. Nobody belongs to a run because of what it may NOT do. The files lie where no program of
the run can take them away, and they are looked at again after the answers, because about a file
that is not there the system says "no" to everybody. Whoever ended before it was asked has said
nothing, so then the look proves nothing and is made once more.

`behind/keeper.py` ends what is left, from a place where the system lets it reach only programs of
the same start. A test can end that one too, or be another process all the time. Then `Marks.end`
does it, with a signal that goes to exactly the program that was asked, or to nobody (`Member.end`).
When the judge itself was killed, `after.py` does the same.
"""

from __future__ import annotations

import ctypes
import os
import signal
import sys
import time
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Final

from harness_eval.arena.bare_table import program_file
from harness_eval.arena.processes import PROC
from harness_eval.core.errors import CoreError

LOOK_S: Final = 0.02
# On a busy computer programs of others end all the time, and some of them right now.
MOST_LOOKS: Final = 500
# So long the judge itself tries to end what is left.
ENDS_S: Final = 10.0
# `SANDBOX_CHECK_NO_REPORT`, alone and with `SANDBOX_FILTER_PATH`.
_QUIETLY: Final = 0x4000_0000
_PATH_QUIETLY: Final = 1 | _QUIETLY
# `PROC_UID_ONLY`: a program behind the wall cannot become one of another user.
_OF_USER: Final = 4
# <sys/proc_info.h>: `struct proc_uniqidentifierinfo` in numbers of eight bytes. The system never
# gives the third one twice, so it is another one when a process id comes round again. The low half
# of the fifth is the version, another one for each program that starts under this process id.
_IDENTITY, _IDENTITY_WORDS = 17, 7
# An audit token has eight numbers. The sixth is the process id and the last one the version.
_TOKEN_WORDS, _TOKEN_PID, _TOKEN_VERSION = 8, 5, 7
# `RUSAGE_INFO_V0` in numbers of eight bytes. The last two are the begin and the end.
_USAGE_WORDS: Final = 12


@cache
def _system() -> ctypes.CDLL:
    system = ctypes.CDLL(None, use_errno=True)
    number, place = ctypes.c_int, ctypes.c_void_p
    # The types of the first three have to be known: on the processors of Apple the ones after them
    # are given in another place.
    system.sandbox_check.argtypes = (number, ctypes.c_char_p, number)
    system.proc_listpids.argtypes = (ctypes.c_uint32, ctypes.c_uint32, place, number)
    system.proc_pidinfo.argtypes = (number, number, ctypes.c_uint64, place, number)
    system.proc_pid_rusage.argtypes = (number, number, place)
    system.proc_signal_with_audittoken.argtypes = (place, number)
    system.mach_timebase_info.argtypes = (place,)
    system.mach_absolute_time.restype = ctypes.c_uint64
    return system


def now() -> int:
    """This moment on a clock that nobody can set. A program began before or after it."""
    return int(_system().mach_absolute_time()) if sys.platform == "darwin" else 0


@cache
def _step_ns() -> tuple[int, int]:
    """How long one step of that clock is, as a fraction."""
    facts = (ctypes.c_uint32 * 2)()
    _system().mach_timebase_info(facts)
    return int(facts[0]), int(facts[1])


def _began(pid: int) -> int | None:
    facts = (ctypes.c_uint64 * _USAGE_WORDS)()
    is_told = _system().proc_pid_rusage(pid, 0, facts) == 0
    return int(facts[_USAGE_WORDS - 2]) or None if is_told else None


def identity_of(pid: int) -> tuple[int, int] | None:
    """What the system never gives twice, and the version."""
    facts = (ctypes.c_uint64 * _IDENTITY_WORDS)()
    size = ctypes.sizeof(facts)
    filled = _system().proc_pidinfo(pid, _IDENTITY, 0, facts, size)
    return (int(facts[2]), int(facts[4]) & 0xFFFF_FFFF) if filled == size else None


def _may_write(pid: int, file: Path) -> bool | None:
    place = ctypes.c_char_p(os.fsencode(file))
    said = _system().sandbox_check(pid, b"file-write-data", _PATH_QUIETLY, place)
    return {0: True, 1: False}.get(said)


def _is_in_a_sandbox(pid: int) -> bool:
    return bool(_system().sandbox_check(pid, None, _QUIETLY) == 1)


def _everybody() -> list[int]:
    """All programs of this user, in one step of the system."""
    count = 4096
    while True:
        numbers = (ctypes.c_int * count)()
        size = ctypes.sizeof(numbers)
        filled = _system().proc_listpids(_OF_USER, os.getuid(), numbers, size)
        # This program is always in the list, and a full one may have left somebody out.
        if filled <= 0:
            raise CoreError("ERR_LEFT", "nobody can say which programs are there")
        if filled < size:
            return list(numbers[: filled // ctypes.sizeof(ctypes.c_int)])
        count *= 2


@dataclass(frozen=True, slots=True)
class Member:
    """`identity` and `began` say later whether the number still means this program."""

    pid: int
    identity: int
    began: int

    @property
    def began_ns(self) -> int:
        """On the clock of `time.monotonic_ns`, which is the same one with another step."""
        count, of = _step_ns()
        return self.began * count // of

    def end(self) -> bool:
        """SIGKILL for exactly this program. When it has ended or another one has its number,
        nobody gets it: the system compares the version when it sends the signal."""
        seen = identity_of(self.pid)
        if seen is None or seen[0] != self.identity:
            return False
        token = (ctypes.c_uint32 * _TOKEN_WORDS)()
        token[_TOKEN_PID], token[_TOKEN_VERSION] = self.pid, seen[1]
        return bool(_system().proc_signal_with_audittoken(token, signal.SIGKILL) == 0)


@dataclass(slots=True)
class Marks:
    """The two files of one run. `member` is the one that its programs may write."""

    member: Path
    canary: Path
    since: int
    _strangers: set[int] = field(default_factory=set)
    # They had ended when they were asked, and nobody has collected them yet.
    _ended: set[int] = field(default_factory=set)
    _files: tuple[int, ...] = ()

    @classmethod
    def beside(cls, run: Path) -> Marks:
        """For a run in this folder. Its programs cannot change the folder above it."""
        marks = cls(*cls.names(run), now())
        for file in (marks.member, marks.canary):
            file.touch(mode=0o600, exist_ok=False)
        marks._files = marks._state()
        return marks

    @classmethod
    def of(cls, run: Path, since: int) -> Marks:
        """Those of a run that another program has begun (`after.py`)."""
        marks = cls(*cls.names(run), since)
        marks._files = marks._state()
        return marks

    @staticmethod
    def names(run: Path) -> tuple[Path, Path]:
        return run.with_suffix(".member"), run.with_suffix(".canary")

    def _state(self) -> tuple[int, ...]:
        return (self.member.lstat().st_ino, self.canary.lstat().st_ino)

    def _is_whole(self) -> bool:
        """The files are there, and this program, which is free, may write both."""
        try:
            is_same = self._state() == self._files
        except OSError:
            return False
        me = os.getpid()
        return is_same and all(_may_write(me, file) is True for file in (self.member, self.canary))

    def _of_the_run(self, pid: int) -> Member | None:
        """Every answer has to be a clear one. A closed canary first says that the next answer is
        final: nobody leaves a sandbox."""
        identity = identity_of(pid)
        is_one = (
            pid != os.getpid()
            and _may_write(pid, self.canary) is False
            and _may_write(pid, self.member) is True
            and _is_in_a_sandbox(pid)
        )
        began = _began(pid)
        if not is_one or identity is None or began is None or began < self.since:
            return None
        # A new program in it has another version, and it is of the run like the one before.
        again = identity_of(pid)
        # The files are looked at here and not only after the look: whoever is named gets the signal
        # at once, and with a killed judge somebody else can take its folder away.
        is_same = again is not None and again[0] == identity[0] and self._is_whole()
        return Member(pid, identity[0], began) if is_same else None

    def look(self, apart: int = 0, *, ends: bool = False) -> list[Member] | None:
        """The programs of this run but `apart`, or nothing when this look proves nothing. With
        `ends` each of them gets the end in the moment in which it is found."""
        everybody = _everybody()
        self._strangers.intersection_update(everybody)
        self._ended.intersection_update(everybody)
        found: list[Member] = []
        is_sure = True
        for pid in everybody:
            if pid in self._strangers or pid == apart:
                continue
            if _may_write(pid, self.canary) is True:
                self._strangers.add(pid)
            elif (member := self._of_the_run(pid)) is not None:
                found.append(member)
                if ends:
                    member.end()
            elif _may_write(pid, self.member) is False and _is_there(pid):
                self._strangers.add(pid)
            elif pid not in self._ended:
                # What it has started since the list was made is only in the next one.
                self._ended.add(pid)
                is_sure = False
        if not self._is_whole():
            self._strangers.clear()
            raise CoreError("ERR_LEFT", "the files by which a run knows its programs are gone")
        return found if found or is_sure else None

    def left(self, apart: int = 0) -> list[Member]:
        """Looks until it is sure."""
        for _ in range(MOST_LOOKS):
            found = self.look(apart)
            if found is not None:
                return found
            time.sleep(LOOK_S)
        raise CoreError("ERR_LEFT", "nobody can say whether a program of the run is still there")

    def end(self, apart: int = 0) -> list[Member]:
        """What the first program of the run could not end, or nobody else can when that one is
        gone. Without a pause: only so it catches one that is another process all the time. Says who
        is still there after all."""
        until = time.monotonic() + ENDS_S
        while time.monotonic() < until:
            if self.look(apart, ends=True) == []:
                return []
        return self.left(apart)


def _is_there(pid: int) -> bool:
    """One that has ended may write nothing either, so its answers mean nothing."""
    try:
        os.getpgid(pid)
    except ProcessLookupError:
        return False
    return True


def named(members: list[Member]) -> str:
    """Their numbers and the names of their files, for a person who wants to end them. The system is
    asked without a program: those of the run may have taken every place."""
    files = {one.pid: program_file(PROC, one.pid) for one in members}
    known = [f"{pid} ({Path(file).name})" for pid, file in files.items() if file]
    return ", ".join(known) or "one that has ended"
