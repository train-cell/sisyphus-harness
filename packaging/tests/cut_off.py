"""Runs a real command of the packaging and ends it with a real SIGKILL just before one of its
steps, or stops it there. It replaces nothing: Python tells it each line before the line runs.

    python3.12 cut_off.py list FILE  COMMAND.py ARGUMENTS   writes the steps of a whole run
    python3.12 cut_off.py kill N     COMMAND.py ARGUMENTS   dies before step N (from 0)
    python3.12 cut_off.py stop N     COMMAND.py ARGUMENTS   stops before step N, as after Ctrl-Z

A step is a line that changes something outside of the program: a file, a link, a lock, a process.
A loss of power between two steps finds what a kill before the second one finds, except for bytes
that did not reach the drive: `test_power_loss.py` looks at those.
"""

from __future__ import annotations

import inspect
import linecache
import os
import re
import runpy
import signal
import sys
from pathlib import Path
from types import FrameType
from typing import Any

PACKAGING = Path(__file__).resolve().parents[1]
CHANGES = re.compile(
    r"\b(?:unlink|rename|replace|rmtree|rmdir|mkdir|symlink_to|copyfile|copyfileobj|write_text"
    r"|chmod|run|let_go|take|flock)\(|\bopen\(.*\"[wax]b?\"|O_CREAT|VACUUM INTO"
)
# In these the same line runs for each file of the program: the first time stands for all.
ONCE = frozenset({"extract", "private_copy", "clear_left"})


class Steps:
    def __init__(self, mode: str, where: str) -> None:
        self.mode, self.where = mode, where
        self.names: list[str] = []
        self.seen: dict[tuple[str, int, int], int] = {}

    def call(self, frame: FrameType, _event: str, _arg: Any) -> Any:
        path = Path(frame.f_code.co_filename)
        if path.parent == PACKAGING:
            return self.line
        # `shutil` removes a folder file by file: a kill in the middle leaves half of it.
        return self.half if frame.f_code.co_name.startswith("_rmtree") else None

    def line(self, frame: FrameType, event: str, _arg: Any) -> Any:
        if event != "line":
            return self.line
        code = frame.f_code
        text = linecache.getline(code.co_filename, frame.f_lineno).strip()
        if CHANGES.search(text) and not text.startswith(("def ", "with sqlite3")):
            is_first = self._times(code.co_filename, frame.f_lineno, 0) == 1
            if is_first or code.co_name not in ONCE:
                self.step(f"{Path(code.co_filename).stem}.{code.co_name}: {text}")
        return self.line

    def half(self, frame: FrameType, event: str, _arg: Any) -> Any:
        text = linecache.getline(frame.f_code.co_filename, frame.f_lineno).strip()
        if event == "line" and text.startswith("os.unlink("):
            caller = frame.f_back
            while caller is not None and Path(caller.f_code.co_filename).parent != PACKAGING:
                caller = caller.f_back
            if caller is not None:
                code = caller.f_code
                if self._times(code.co_filename, caller.f_lineno, frame.f_lineno) == 2:
                    self.step(f"{Path(code.co_filename).stem}.{code.co_name}: half of a folder")
        return self.half

    def _times(self, *place: Any) -> int:
        self.seen[place] = self.seen.get(place, 0) + 1
        return self.seen[place]

    def step(self, name: str) -> None:
        if self.mode != "list" and len(self.names) == int(self.where):
            how = signal.SIGKILL if self.mode == "kill" else signal.SIGSTOP
            sys.stdout.write(f"before {name}\n")
            sys.stdout.flush()
            os.kill(os.getpid(), how)
        self.names.append(name)

    def write(self) -> None:
        if self.mode == "list":
            Path(self.where).write_text("\n".join(self.names) + "\n", encoding="utf-8")


def main() -> None:
    mode, where, script, *arguments = sys.argv[1:]
    assert inspect.currentframe() is not None, "this Python tells nobody its lines"
    steps = Steps(mode, where)
    sys.argv = [script, *arguments]
    sys.path.insert(0, str(PACKAGING))
    sys.settrace(steps.call)
    try:
        runpy.run_path(script, run_name="__main__")
    finally:
        sys.settrace(None)
        steps.write()


if __name__ == "__main__":
    main()
