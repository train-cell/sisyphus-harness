"""Runs one test file of Python for the judge, and reports through the pipe that only the judge has
given it: `pytest_run.py run|names <file>`.

The pipe is taken out of the environment before the first line of a test is loaded, and no program
that a test starts gets it. Each thing goes into it at the moment when it is known, one JSON object
in a line, so nobody can take it back afterwards. The code of the change works in this program
itself, though. What it makes of its own tests before they are known nobody can prove
(`docs/guides/CORE-CHANGES.md`).
"""

from __future__ import annotations

import json
import os
import sys
from contextlib import suppress
from typing import Any

import pytest

SETTINGS = ["-q", "--tb=short", "-p", "no:cacheprovider", "--continue-on-collection-errors"]


class Told:
    def __init__(self, pipe: int) -> None:
        self._pipe = pipe

    def say(self, **what: object) -> None:
        line = json.dumps(what).encode() + b"\n"
        while line:
            line = line[os.write(self._pipe, line) :]

    @pytest.hookimpl(trylast=True)
    def pytest_collection_finish(self, session: pytest.Session) -> None:
        self.say(names=[item.nodeid for item in session.items])

    def pytest_collectreport(self, report: pytest.CollectReport) -> None:
        if report.failed:
            self.say(broken=message_of(report))

    def pytest_runtest_logreport(self, report: pytest.TestReport) -> None:
        said = [str(report.when), report.outcome, message_of(report), causes_of(report)]
        self.say(name=report.nodeid, said=said)


def message_of(report: pytest.CollectReport | pytest.TestReport) -> str:
    """The words of the error itself, and not those of the lines around it."""
    crash: Any = getattr(report.longrepr, "reprcrash", None)
    return str(crash.message if crash is not None else report.longrepr or "")


def causes_of(report: pytest.TestReport) -> str:
    """The words of the errors behind it. A library that cannot reach an address raises one of its
    own, and only the one behind that says why."""
    chain: Any = getattr(report.longrepr, "chain", ())
    return "\n".join(str(crash.message) for _, crash, _ in chain if crash is not None)


def main(what: str, file: str) -> int:
    number = int(os.environ.pop("HARNESS_TOLD"))
    os.set_inheritable(number, False)

    def close() -> None:
        # A test can have closed it already, and then this file has no result.
        with suppress(OSError):
            os.close(number)

    os.register_at_fork(after_in_child=close)
    told = Told(number)
    words = [*SETTINGS, *(["--collect-only"] if what == "names" else []), file]
    code = int(pytest.main(words, plugins=[told]))
    told.say(code=code)
    return code


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
