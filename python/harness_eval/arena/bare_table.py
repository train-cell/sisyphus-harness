"""What the system says about the processes, without starting a program.

`ps` and `lsof` are processes too. A program that takes every place of this user leaves none for
them, and then nobody could see what has to be stopped. They are slow as well, and a runner looks
several times a second. So the system is asked by calls here.
"""

from __future__ import annotations

import ctypes
import os
import socket
import struct
import sys
import time
from collections.abc import Iterator
from functools import cache
from pathlib import Path

# (process, parent, group, user, memory in KiB, start in seconds)
Row = tuple[int, int, int, int, int, int]

# macOS. What `sysctl` is asked: every process, only one, and what one of them was started with.
_KERN, _PROC, _ALL, _ONLY, _STARTED_WITH = 1, 14, 0, 1, 49
# <sys/sysctl.h>: `struct kinfo_proc`, and where in it the start, the state, the number, the user,
# the parent and the group stand.
_ONE = 648
_START, _STATE, _PID, _USER, _PARENT = 0, 36, 40, 420, 560
_ENDED = 5
# <sys/proc_info.h>: `struct proc_bsdinfo`, and where in it the start stands.
_ABOUT_ONE, _START_OF_ONE = (3, 136), 120
# New processes may come between the question for the size and the one for the list.
_SPARE, _TRIES = 64 * _ONE, 5
# <sys/proc_info.h>: the open files, the memory and the folders of a process, and what is told
# about an open file, by its kind.
_FILES, _FOLDERS, _ABOUT_MEMORY = 1, 9, (4, 96)
_FILE, _SOCKET, _PIPE = 1, 2, 6
_ABOUT = {_FILE: (2, 1200), _SOCKET: (3, 792), _PIPE: (6, 184)}
_FILE_NAME, _FOLDER_NAME, _SOCKET_FAMILY, _SOCKET_NAME, _OTHER_END = 176, 152, 184, 282, 168
_IN_FILES = 1
_LONGEST_PATH = 4096
# What only we give a program: the folders of an attempt, and the marks of our own helpers.
_GIVEN = (b"HOME=", b"TMPDIR=", b"APP_HOME=", b"HARNESS_")
# One that is just becoming another program (exec) shows nothing for some milliseconds.
_BECOMING_S, _AGAIN_S = 0.2, 0.001


def rows(proc: Path) -> Iterator[Row]:
    """Every process that runs. One that has ended and waits for its parent does not count. `proc`
    is the folder in which Linux shows them. On macOS nobody is told the memory of a program of
    somebody else, and it stands here as 0."""
    return _of_linux(proc) if proc.is_dir() else _of_macos()


def state_and_start(proc: Path, pid: int) -> tuple[bool, int] | None:
    """Whether the process with this number has ended and waits for its parent, and when it began,
    asked at this moment. None when nobody has the number."""
    if proc.is_dir():
        try:
            return _of_one_in_linux(proc / str(pid), _boot_time(proc))[:2]
        except (OSError, ValueError, IndexError):
            # intentionally ignored: it ended just now, and nobody is signalled for a guess
            return None
    if told := _told(pid, *_ABOUT_ONE):
        return False, struct.unpack_from("=Q", told, _START_OF_ONE)[0]
    # That was quick, and it says nothing about one that has ended, or that has the rights of
    # somebody else.
    row = _asked(_PROC, _ONLY, pid)
    if len(row) != _ONE:
        return None
    return row[_STATE] == _ENDED, struct.unpack_from("=q", row, _START)[0]


def boot_name(proc: Path) -> str:
    """A name that the system gives to the time since its last start, or nothing."""
    linux = proc / "sys" / "kernel" / "random" / "boot_id"
    if linux.is_file():
        return linux.read_text(encoding="ascii").strip()
    size, name = ctypes.c_size_t(64), ctypes.create_string_buffer(64)
    if sys.platform != "darwin" or _system().sysctlbyname(
        b"kern.bootsessionuuid", name, ctypes.byref(size), None, 0
    ):
        return ""
    return name.value.decode("ascii")


def is_in_environment(proc: Path, pid: int, mark: str) -> bool:
    """Whether this process was given the mark in a variable of ours. Nothing of it is kept. Other
    variables prove nothing: a shell of a person writes the folder in which it stands into PWD and
    OLDPWD. One that has ended or belongs to another user shows none."""
    words = _environment(proc, pid)
    return any(word.startswith(_GIVEN) and mark.encode() in word for word in words)


def _environment(proc: Path, pid: int) -> list[bytes]:
    if proc.is_dir():
        try:
            return (proc / str(pid) / "environ").read_bytes().split(b"\0")
        except OSError:
            return []
    end = time.monotonic() + _BECOMING_S
    while not (raw := _asked(_STARTED_WITH, pid)) and time.monotonic() < end:
        if (now := state_and_start(proc, pid)) is None or now[0]:
            return []
        time.sleep(_AGAIN_S)
    # The number of the arguments, the program, some zeros, the arguments, and then what counts.
    count = int.from_bytes(raw[:4], sys.byteorder)
    return raw[4:].partition(b"\0")[2].lstrip(b"\0").split(b"\0")[count:]


def open_names(proc: Path, pid: int) -> Iterator[tuple[str, str]]:
    """What this process has open, each with its kind: its folder ("cwd"), its "program", every
    "file" (on a Mac a named socket too), and the number of each "pipe". Nothing for one that has
    ended."""
    return _open_in_linux(proc / str(pid)) if proc.is_dir() else _open_in_macos(pid)


def program_file(proc: Path, pid: int) -> str:
    """The file of the program that this process runs, or nothing when nobody is told it: it has
    ended, or on Linux it belongs to another user."""
    return next((name for kind, name in open_names(proc, pid) if kind == "program"), "")


def answers_in_full(proc: Path) -> bool:
    """Whether the system answers every question of this file, in the form that we know. Of
    ourselves we know the answers. Without this a macOS with other forms, or a sandbox that forbids
    one question, would only look as if nobody had anything open."""
    if proc.is_dir():
        return True
    me = os.getpid()
    # A socket of our own has no name.
    known = {("file", os.devnull), ("file", "")}
    try:
        with socket.socket(socket.AF_UNIX), Path(os.devnull).open("rb"):
            ends = os.pipe()
            known.add(("pipe", str(os.fstat(ends[0]).st_ino)))
            told = set(_open_in_macos(me))
            for end in ends:
                os.close(end)
    except OSError:
        # intentionally ignored: no place for one more open file says nothing about the answers
        return True
    return known <= told and bool(_told(me, *_ABOUT_MEMORY) and _asked(_STARTED_WITH, me))


def _open_in_linux(place: Path) -> Iterator[tuple[str, str]]:
    kinds = {"cwd": "cwd", "exe": "program"}
    for link in (place / "cwd", place / "exe", *_listed(place / "fd")):
        try:
            name = link.readlink().as_posix()
        except OSError:
            # intentionally ignored: it ended or belongs to another user
            continue
        pipe = name.removeprefix("pipe:[")
        yield ("pipe", pipe[:-1]) if pipe != name else (kinds.get(link.name, "file"), name)


def _listed(folder: Path) -> list[Path]:
    try:
        return list(folder.iterdir())
    except OSError:
        return []


def _open_in_macos(pid: int) -> Iterator[tuple[str, str]]:
    if folders := _told(pid, _FOLDERS, 2352):
        yield "cwd", _path(folders, _FOLDER_NAME)
    program = ctypes.create_string_buffer(_LONGEST_PATH)
    if _system().proc_pidpath(pid, program, _LONGEST_PATH) > 0:
        yield "program", _path(program.raw, 0)
    listed = _told_all(pid)
    for at in range(0, len(listed), 8):
        number, kind = struct.unpack_from("=iI", listed, at)
        question, size = _ABOUT.get(kind, (0, 0))
        answer = ctypes.create_string_buffer(size)
        if not size or _system().proc_pidfdinfo(pid, number, question, answer, size) != size:
            continue
        if kind == _PIPE:
            yield "pipe", str(int.from_bytes(answer.raw[_OTHER_END:][:8], sys.byteorder))
        elif kind == _FILE:
            yield "file", _path(answer.raw, _FILE_NAME)
        elif struct.unpack_from("=i", answer.raw, _SOCKET_FAMILY)[0] == _IN_FILES:
            yield "file", _path(answer.raw, _SOCKET_NAME)


@cache
def _system() -> ctypes.CDLL:
    system = ctypes.CDLL(None, use_errno=True)
    number, place = ctypes.c_int, ctypes.c_void_p
    system.proc_pidinfo.argtypes = (number, number, ctypes.c_uint64, place, number)
    system.proc_pidfdinfo.argtypes = (number, number, number, place, number)
    system.proc_pidpath.argtypes = (number, place, ctypes.c_uint32)
    system.sysctl.argtypes = (place, ctypes.c_uint, place, place, place, ctypes.c_size_t)
    system.sysctlbyname.argtypes = (ctypes.c_char_p, place, place, place, ctypes.c_size_t)
    return system


def _asked(*question: int) -> bytes:
    """The answer of `sysctl`, or nothing when it gives none."""
    names = (ctypes.c_int * (len(question) + 1))(_KERN, *question)
    size = ctypes.c_size_t(0)
    for _ in range(_TRIES):
        if _system().sysctl(names, len(names), None, ctypes.byref(size), None, 0):
            return b""
        size.value += _SPARE
        answer = ctypes.create_string_buffer(size.value)
        if not _system().sysctl(names, len(names), answer, ctypes.byref(size), None, 0):
            return answer.raw[: size.value]
    return b""


def _told(pid: int, question: int, size: int) -> bytes:
    """Nothing comes back for a process that has ended, and for most of another user."""
    answer = ctypes.create_string_buffer(size)
    got = _system().proc_pidinfo(pid, question, 0, answer, size)
    return answer.raw if got == size else b""


def _told_all(pid: int) -> bytes:
    size = _system().proc_pidinfo(pid, _FILES, 0, None, 0)
    if size <= 0:
        return b""
    answer = ctypes.create_string_buffer(size)
    got = _system().proc_pidinfo(pid, _FILES, 0, answer, size)
    return answer.raw[: max(0, got)]


def _path(answer: bytes, at: int) -> str:
    return os.fsdecode(answer[at:].partition(b"\0")[0])


def _of_macos() -> Iterator[Row]:
    if sys.platform != "darwin":
        return
    # A system with longer rows would give a list of other processes than there are.
    if len(_asked(_PROC, _ONLY, os.getpid())) != _ONE:
        return
    listed = _asked(_PROC, _ALL, 0)
    for at in range(0, len(listed), _ONE):
        if listed[at + _STATE] == _ENDED:
            continue
        (started,) = struct.unpack_from("=q", listed, at + _START)
        (pid,) = struct.unpack_from("=i", listed, at + _PID)
        (user,) = struct.unpack_from("=I", listed, at + _USER)
        parent, group = struct.unpack_from("=ii", listed, at + _PARENT)
        memory = _told(pid, *_ABOUT_MEMORY)
        in_use = struct.unpack_from("=Q", memory, 8)[0] // 1024 if memory else 0
        yield pid, parent, group, user, in_use, started


def _of_linux(proc: Path) -> Iterator[Row]:
    began = _boot_time(proc)
    for place in proc.iterdir():
        if not place.name.isdigit():
            continue
        try:
            user = place.stat().st_uid
            ended, started, parts = _of_one_in_linux(place, began)
        except OSError:
            # intentionally ignored: it ended between the two looks
            continue
        if not ended:
            memory = int(parts[20]) * os.sysconf("SC_PAGE_SIZE") // 1024
            yield int(place.name), int(parts[0]), int(parts[1]), user, memory, started


def _of_one_in_linux(place: Path, began: int) -> tuple[bool, int, list[str]]:
    """Whether it has ended, when it began, and what stands behind the state."""
    text = (place / "stat").read_text(encoding="utf-8", errors="replace")
    # The name comes second, in brackets, and may hold brackets and spaces itself.
    state, *parts = text.rpartition(")")[2].split()
    return state == "Z", began + int(parts[18]) // os.sysconf("SC_CLK_TCK"), parts


def _boot_time(proc: Path) -> int:
    lines = (proc / "stat").read_text(encoding="ascii").splitlines()
    return next((int(line.split()[1]) for line in lines if line.startswith("btime ")), 0)
