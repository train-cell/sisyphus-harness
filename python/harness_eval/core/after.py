"""Ends what is left of a run when the judge was killed in the middle of it.

The first program of a run notices that too, and ends the groups that it has started. What has left
its group is known only by its sandbox (`left.py`), and behind the wall nobody can ask for that. So
while a run works, this program waits beside the judge: outside of the wall, and in a session of its
own, because the kernel ends a judge that hangs together with its group. It holds one end of a pipe.
The first line names the run. A second one says that the judge has seen to everything, and an end
without it that the judge is gone.
"""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from subprocess import DEVNULL, PIPE, Popen
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.left import Marks

_ALONE: Final = Path(__file__).resolve().parents[1] / "alone.py"
_NAME: Final = "harness_eval.core.after"


@contextmanager
def watched(run: Path, marks: Marks | None) -> Iterator[None]:
    """While this lasts, a killed judge leaves nobody of the run in this folder at work. Without
    `marks` everything ends with the first program anyway."""
    if marks is None:
        yield
        return
    command = [sys.executable, "-I", "-S", "-B", str(_ALONE), _NAME]
    try:
        beside = Popen(
            command, stdin=PIPE, stdout=DEVNULL, stderr=DEVNULL, env={}, start_new_session=True
        )
    except OSError as error:
        why = f"nobody would end what a killed judge leaves: {error.strerror}"
        raise CoreError("ERR_LEFT", why) from None
    with beside:
        _say(beside, [str(run), marks.since])
        yield
        _say(beside, "done")


def _say(beside: Popen[bytes], what: object) -> None:
    assert beside.stdin is not None
    try:
        beside.stdin.write(json.dumps(what).encode() + b"\n")
        beside.stdin.flush()
    except BrokenPipeError:
        # intentionally ignored: somebody has ended it, and the judge itself still ends the rest
        return


def main() -> int:
    lines = sys.stdin.buffer
    run, since = json.loads(lines.readline())
    marks = Marks.of(Path(run), since)
    if not lines.readline():
        marks.end()
    return 0


if __name__ == "__main__":
    sys.exit(main())
