"""Stands behind the wall as the first program of a run, and starts all others.

Each of them can get a pipe of its own, and nobody else gets it: neither a file nor another program
is on the way of what it reports. This program knows no result and judges none. It hands on what it
has heard, one JSON object in a line, and then it waits for the judge.

When the judge has found a program that a run has left behind, this one ends it. The system lets a
program behind the wall signal only those of the same start of the wall. So whatever number comes
here, a program of the person cannot be hit, not even when the number went to somebody else.

The judge gives the text of this file to Python, so nothing below the code of a change is loaded for
it. It uses only the library of Python.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

TOLD = "HARNESS_TOLD"
MOST_TOLD = 64 << 20
# So long a pipe may stay open after the end of the program that it belongs to.
CLOSES_S = 2.0
LOOK_S = 0.02


class Heard(threading.Thread):
    """Everything that comes out of one pipe, up to a limit. Only the thread closes its end."""

    def __init__(self, most: int) -> None:
        super().__init__(daemon=True)
        self.source, self.given = os.pipe()
        self.most, self.data, self.is_too_much = most, bytearray(), False
        self.last = time.monotonic()

    def run(self) -> None:
        while chunk := os.read(self.source, 1 << 16):
            self.last = time.monotonic()
            room = self.most - len(self.data)
            self.data += chunk[:room]
            self.is_too_much |= len(chunk) > room
        os.close(self.source)

    def text(self) -> str:
        return bytes(self.data).decode("utf-8", "replace")


def end(child: subprocess.Popen[bytes]) -> None:
    """The program and its group. What has left the group is found by the judge."""
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # intentionally ignored: the group is gone, and then there is only the program itself
        child.kill()
    child.wait()


def run(program: dict[str, Any], last: float) -> dict[str, Any]:
    """One program from its start to its end."""
    began = time.monotonic()
    until = min(last, began + program["limit_s"])
    if until <= began:
        return {"code": None, "problem": "the run had no time left for it"}
    pipes = {name: Heard(program["most"]) for name in ("out", "err")}
    env, passed = {**os.environ, **program["env"]}, tuple[int, ...]()
    if program["reports"]:
        pipes["told"] = Heard(MOST_TOLD)
        passed = (pipes["told"].given,)
        env[TOLD] = str(pipes["told"].given)
    try:
        child = subprocess.Popen(
            program["words"], cwd=program["where"], env=env, stdin=subprocess.DEVNULL,
            stdout=pipes["out"].given, stderr=pipes["err"].given, pass_fds=passed,
            start_new_session=True,
        )  # fmt: skip
    except OSError as error:
        return {"code": None, "problem": f"it does not start: {error.strerror}"}
    finally:
        for pipe in pipes.values():
            pipe.start()
            os.close(pipe.given)
    problem, quiet_s = "", program["quiet_s"]
    while child.poll() is None and not problem:
        silent_s = time.monotonic() - max(pipe.last for pipe in pipes.values())
        if quiet_s is not None and silent_s >= quiet_s:
            problem = f"it said nothing for {quiet_s:.0f} s"
        elif time.monotonic() >= until:
            problem = f"it took longer than {until - began:.0f} s"
        elif any(pipe.is_too_much for pipe in pipes.values()):
            problem = "it wrote too much"
        time.sleep(LOOK_S)
    end(child)
    closes = time.monotonic() + CLOSES_S
    for pipe in pipes.values():
        pipe.join(max(0.0, closes - time.monotonic()))
    if any(pipe.is_too_much for pipe in pipes.values()):
        problem = problem or "it wrote too much"
    if "told" in pipes and pipes["told"].is_alive():
        problem = problem or "somebody else holds the pipe of its report"
    return {
        "code": child.returncode,
        "problem": problem,
        **{name: pipe.text() for name, pipe in pipes.items()},
    }


def end_left(pids: list[int], judge: int) -> dict[str, Any]:
    """Ends these programs, if this wall is one that lets nobody reach a program outside of it."""
    try:
        os.kill(judge, 0)
    except PermissionError:
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                # intentionally ignored: the judge looks again and sees who is still there
                continue
        return {"tried": True}
    except ProcessLookupError:
        # intentionally ignored: without the judge nobody waits for an answer
        return {"tried": False}
    return {"tried": False}


def main(asked: int, answers: int) -> None:
    for number in (asked, answers):
        os.set_inheritable(number, False)
    guard = threading.Lock()

    def tell(what: dict[str, Any]) -> None:
        line = json.dumps(what).encode() + b"\n"
        with guard, os.fdopen(os.dup(answers), "wb") as pipe:
            pipe.write(line)

    with os.fdopen(asked, encoding="utf-8") as questions:
        task = json.loads(questions.readline())
        last = time.monotonic() + task["limit_s"]

        def one(number: int) -> None:
            tell({"number": number, **run(task["programs"][number], last)})

        with ThreadPoolExecutor(max_workers=task["at_once"]) as pool:
            list(pool.map(one, range(len(task["programs"]))))
        tell({"ended": True})
        for line in questions:
            told = json.loads(line)
            tell(end_left(told["end"], told["judge"]))


if __name__ == "__main__":
    main(*map(int, sys.argv[1:3]))
