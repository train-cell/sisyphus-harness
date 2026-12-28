"""What no test can do behind the wall, and the words by which one sees that this was the reason.

The author of a change hears the list before the first test is written
(`harness_evolve/core/orders.py`), and whoever reads that a test does not pass hears which of it was
the reason. What is said then always comes out of this list and never out of the test, so nothing in
it can be an order from somebody else.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final


@dataclass(frozen=True)
class Closed:
    """`does` goes on after "a test cannot"."""

    does: str
    seen: re.Pattern[str]


_NOT: Final = r"(?:not permitted|EPERM|EACCES|[Pp]ermission denied)"
_NO_FILE: Final = r"(?:ENOENT|EPERM|No such file|not permitted|Cannot find module|does not exist)"
_MEASURE: Final = r"evals/(?:dev|frozen|generator|experiments)\b"

# The first one that fits is the reason, so what has a name of its own stands before the rest.
CLOSED: Final = (
    Closed(
        "open a port, reach one, or end a program that is not its own",
        re.compile(
            r"\b(?:listen|bind|connect|kill) (?:EPERM|EACCES)\b"
            # A place that it may not reach would stand behind this in Python.
            r"|PermissionError: \[Errno 1\] Operation not permitted(?!: ['\"])"
            r"|\bOs \{ code: 1, kind: PermissionDenied\b"
        ),
    ),
    Closed(
        "ask for the list of processes",
        re.compile(
            rf"ERR_PROCESS_TABLE\b|processes cannot be listed|\bps\b[^\n]{{0,20}}{_NOT}"
            rf"|{_NOT}[^\n]{{0,20}}\bps\b"
        ),
    ),
    Closed(
        "start a sandbox",
        re.compile(r"\bsandbox_apply\b|\bno sandbox-exec\b|inside a sandbox already"),
    ),
    Closed("start a browser", re.compile(r"\bbrowserType\.launch\b")),
    Closed(
        "read what a change is measured with (the tasks and the experiments in `evals/`)",
        re.compile(rf"{_NO_FILE}[^\n]*{_MEASURE}|{_MEASURE}[^\n]*{_NO_FILE}"),
    ),
    Closed(
        "write beside the code, or reach a file of the person",
        re.compile(
            r"EPERM: operation not permitted, \w+ '"
            r"|PermissionError: \[Errno 1\] Operation not permitted: ['\"]"
        ),
    ),
)
# What a test can do instead of a port, a list or a file of somebody else.
INSTEAD: Final = (
    "call the function that does the work",
    "use a Unix socket in its folder for temporary files",
    "write a file into that folder",
)


def cause_in(error: str) -> str:
    """What of the list these words of an error tell about, or nothing."""
    return next((one.does for one in CLOSED if one.seen.search(error)), "")
