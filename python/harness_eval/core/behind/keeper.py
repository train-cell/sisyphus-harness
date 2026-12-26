"""Stands behind the wall as the first program of a run, and starts all others.

Each of them can get a pipe of its own, and nobody else gets it: neither a file nor another program
is on the way of what it reports. This program knows no result and judges none. It hands on what it
has heard, one JSON object in a line, and then it waits for the judge.

When the judge has found programs of the run, this one ends those that a test has left behind. The
system lets a program behind the wall signal only those of the same start of the wall. So whatever
number comes here, a program of the person cannot be hit, not even when the number went to somebody
else. It does that while others still work, because a run has hundreds of files.

The pipe with the questions is also the sign that the judge is there. When it closes, nobody waits
for the run, and everything ends.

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
NOBODY_WAITS = "nobody waits for it any more"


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


class Works:
    """Which programs work now, and since when, on the clock that also says when each program of
    the computer began."""

    def __init__(self) -> None:
        self.guard = threading.Lock()
        self.since: dict[int, int] = {}
        # Nobody waits for the run any more.
        self.is_over = threading.Event()

    def begins(self, number: int) -> None:
        with self.guard:
            self.since[number] = time.monotonic_ns()

    def ends(self, number: int) -> None:
        with self.guard:
            del self.since[number]

    def left_of(self, found: list[list[int]]) -> list[int]:
        """Those that no program has started which works now: all of these began later."""
        with self.guard:
            first = min(self.since.values(), default=None)
        return [pid for pid, began in found if first is None or began < first]


def end(child: subprocess.Popen[bytes]) -> None:
    """The program and its group. What has left the group is found by the judge."""
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # intentionally ignored: the group is gone, and then there is only the program itself
        child.kill()
    child.wait()


def run(program: dict[str, Any], last: float, is_over: threading.Event) -> dict[str, Any]:
    """One program from its start to its end."""
    if is_over.is_set():
        return {"code": None, "problem": NOBODY_WAITS}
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
        elif is_over.is_set():
            problem = NOBODY_WAITS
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
    guard, works = threading.Lock(), Works()

    def tell(what: dict[str, Any]) -> None:
        line = json.dumps(what).encode() + b"\n"
        try:
            with guard, os.fdopen(os.dup(answers), "wb") as pipe:
                pipe.write(line)
        except BrokenPipeError:
            # The judge is gone, so nobody waits.
            works.is_over.set()

    questions = os.fdopen(asked, encoding="utf-8")
    task = json.loads(questions.readline())
    last = time.monotonic() + task["limit_s"]

    def listen() -> None:
        try:
            for line in questions:
                told = json.loads(line)
                tell(end_left(works.left_of(told["end"]), told["judge"]))
        finally:
            works.is_over.set()

    def one(number: int) -> None:
        works.begins(number)
        try:
            said = run(task["programs"][number], last, works.is_over)
        finally:
            works.ends(number)
        tell({"number": number, **said})

    listener = threading.Thread(target=listen, daemon=True)
    listener.start()
    with ThreadPoolExecutor(max_workers=task["at_once"]) as pool:
        list(pool.map(one, range(len(task["programs"]))))
    tell({"ended": True})
    listener.join()


if __name__ == "__main__":
    main(*map(int, sys.argv[1:3]))
