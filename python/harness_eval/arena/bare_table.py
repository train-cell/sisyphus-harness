"""The list of processes without starting a program.

`ps` is a process too. A program that takes every place of this user leaves none for it, and then
nobody could see what has to be stopped. So the system is asked by a call here. It says nothing
about the memory and leaves out what belongs to others, so `ps` stays the first choice.
"""

from __future__ import annotations

import ctypes
import os
import struct
import sys
from collections.abc import Iterator
from functools import cache
from pathlib import Path

# (process, parent, group, user, start in seconds)
Row = tuple[int, int, int, int, int]

# <sys/proc_info.h> of macOS: `struct proc_bsdinfo`, and the question that is answered with it.
_ABOUT = struct.Struct("=12I16s32s5Ii2Q")
_QUESTION = 3
# New processes may come between the two calls.
_SPARE = 1024


def rows(proc: Path) -> Iterator[Row]:
    """Every process of this user that runs. `proc` is the folder in which Linux shows them."""
    return _of_linux(proc) if proc.is_dir() else _of_macos()


@cache
def _system() -> ctypes.CDLL:
    system = ctypes.CDLL(None, use_errno=True)
    number, place = ctypes.c_int, ctypes.c_void_p
    system.proc_listallpids.argtypes = (place, number)
    system.proc_pidinfo.argtypes = (number, number, ctypes.c_uint64, place, number)
    return system


def _of_macos() -> Iterator[Row]:
    if sys.platform != "darwin":
        return
    system = _system()
    numbers = (ctypes.c_int * (max(0, system.proc_listallpids(None, 0)) + _SPARE))()
    count = system.proc_listallpids(numbers, ctypes.sizeof(numbers))
    answer = ctypes.create_string_buffer(_ABOUT.size)
    for pid in numbers[: max(0, count)]:
        # Nothing comes back for one that has ended, and for one of another user.
        if system.proc_pidinfo(pid, _QUESTION, 0, answer, _ABOUT.size) == _ABOUT.size:
            found = _ABOUT.unpack(answer.raw)
            yield found[3], found[4], found[15], found[5], found[20]


def _of_linux(proc: Path) -> Iterator[Row]:
    me, ticks, began = os.getuid(), os.sysconf("SC_CLK_TCK"), _boot_time(proc)
    for place in proc.iterdir():
        if not place.name.isdigit():
            continue
        try:
            if place.stat().st_uid != me:
                continue
            text = (place / "stat").read_text(encoding="utf-8", errors="replace")
        except OSError:
            # intentionally ignored: it ended between the two looks
            continue
        # The name comes second, in brackets, and may hold brackets and spaces itself.
        state, *parts = text.rpartition(")")[2].split()
        if state != "Z":
            yield int(place.name), int(parts[0]), int(parts[1]), me, began + int(parts[18]) // ticks


def _boot_time(proc: Path) -> int:
    lines = (proc / "stat").read_text(encoding="ascii").splitlines()
    return next((int(line.split()[1]) for line in lines if line.startswith("btime ")), 0)
