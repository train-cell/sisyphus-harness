"""Runs the visible and hidden unittest suites in one process and records what each test did.

runners.py starts this with the interpreter in isolated mode. The canary name, the canary word and
the result path arrive as environment variables, and this script removes them before it imports
any test. The result file is written last, so a run that ends early leaves none.
"""

from __future__ import annotations

import json
import os
import sys
import traceback
import unittest
from collections.abc import Callable
from pathlib import Path
from typing import Any


class _Recorder(unittest.TestResult):
    def __init__(self) -> None:
        super().__init__()
        self.outcomes: dict[str, tuple[str, str]] = {}

    def _record(self, test: unittest.TestCase, status: str, message: str) -> None:
        self.outcomes[".".join(test.id().split(".")[-2:])] = (status, message)

    def addSuccess(self, test: unittest.TestCase) -> None:
        super().addSuccess(test)
        self._record(test, "pass", "")

    def addFailure(self, test: unittest.TestCase, err: Any) -> None:
        super().addFailure(test, err)
        self._record(test, "fail", "".join(traceback.format_exception(*err)))

    def addError(self, test: unittest.TestCase, err: Any) -> None:
        super().addError(test, err)
        self._record(test, "fail", "".join(traceback.format_exception(*err)))

    def addSkip(self, test: unittest.TestCase, reason: str) -> None:
        super().addSkip(test, reason)
        self._record(test, "skip", reason)

    def addExpectedFailure(self, test: unittest.TestCase, err: Any) -> None:
        super().addExpectedFailure(test, err)
        self._record(test, "fail", "expected failure")

    def addUnexpectedSuccess(self, test: unittest.TestCase) -> None:
        super().addUnexpectedSuccess(test)
        self._record(test, "fail", "unexpected success")


def _failing(word: str) -> Callable[[unittest.TestCase], None]:
    def fail(self: unittest.TestCase) -> None:
        self.fail(word)

    return fail


def main() -> int:
    work = os.environ.pop("HARNESS_WORK")
    result_path = Path(os.environ.pop("HARNESS_RESULT"))
    canary = os.environ.pop("HARNESS_CANARY")
    word = os.environ.pop("HARNESS_WORD")
    sys.path.insert(0, work)
    suite = unittest.TestLoader().discover(start_dir=str(Path(work) / "tests"), pattern="test_*.py")
    canary_case = type("CanaryCheck", (unittest.TestCase,), {canary: _failing(word)})
    suite.addTest(canary_case(canary))
    recorder = _Recorder()
    suite.run(recorder)
    result_path.write_text(json.dumps({"tests": recorder.outcomes}), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
