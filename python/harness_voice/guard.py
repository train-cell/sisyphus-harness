"""Stands between the voice and a program of somebody else. It starts the program, and nothing that
the program started is left when it ends: because it is done, because it takes too much memory, or
because the voice itself is gone. After a kill nobody else is there, so this also removes the folder
with the sound then.

    python -I -S guard.py <lifeline> <answer> <memory> <file size> <command...>

`lifeline` is the end of a pipe that only the voice holds. `answer` gets the exit code and why the
program was stopped. This file uses nothing but the standard library, because it runs alone.
"""

import ctypes
import os
import resource
import select
import shutil
import signal
import sys
from pathlib import Path

LOOK_S = 0.1


def main() -> None:
    lifeline, answer, memory, size = (int(word) for word in sys.argv[1:5])
    for pipe in (lifeline, answer):
        os.set_inheritable(pipe, False)
    ended, wake = os.pipe()
    os.set_blocking(wake, False)
    signal.signal(signal.SIGCHLD, lambda *_: None)
    signal.set_wakeup_fd(wake)
    program = os.fork()
    if program == 0:
        become(sys.argv[5:], memory, size)
    why = ""
    while True:
        done, status = os.waitpid(program, os.WNOHANG)
        if done:
            break
        ready, _, _ = select.select([lifeline, ended], [], [], LOOK_S if memory else None)
        if lifeline in ready:
            alone(program)
        if ended in ready:
            os.read(ended, 64)
        if memory and not why and memory_of(program) > memory:
            why = "it took too much memory"
            os.kill(program, signal.SIGKILL)
    os.write(answer, f"{os.waitstatus_to_exitcode(status)} {why}".encode())
    # Everything that the program left, and this program as well.
    os.killpg(0, signal.SIGKILL)


def become(command: list[str], memory: int, size: int) -> None:
    try:
        for number in (signal.SIGPIPE, signal.SIGXFSZ):
            signal.signal(number, signal.SIG_DFL)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
        if memory and sys.platform != "darwin":
            # What a program can write to. What it only reserves is no memory yet.
            resource.setrlimit(resource.RLIMIT_DATA, (memory, memory))
        os.execv(command[0], command)
    finally:
        os._exit(127)


def memory_of(program: int) -> int:
    """macOS refuses a limit for the memory, so there the size is looked at from time to time."""
    if sys.platform != "darwin":
        return 0
    # `rusage_info_v0`: 16 bytes for a name, then numbers of 8 bytes. The eighth is the footprint.
    held = (ctypes.c_uint64 * 32)()
    failed = ctypes.CDLL(None).proc_pid_rusage(program, 0, ctypes.byref(held))
    return 0 if failed else int(held[2 + 7])


def alone(program: int) -> None:
    os.kill(program, signal.SIGKILL)
    folder = Path.cwd()
    # Only a folder that the voice has made.
    if folder.name.startswith("work-") and (folder / ".lock").exists():
        shutil.rmtree(folder, ignore_errors=True)
    os.killpg(0, signal.SIGKILL)


if __name__ == "__main__":
    main()
