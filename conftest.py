"""Shared test setup: a fixed clock zone and a machine-readable list of results."""

import json
import os
import time
from pathlib import Path

import pytest

os.environ["TZ"] = "UTC"
time.tzset()
_results: dict[str, str] = {}


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    if report.when == "call" or report.outcome != "passed":
        previous = _results.get(report.nodeid)
        if previous != "failed":
            _results[report.nodeid] = report.outcome


def pytest_sessionfinish() -> None:
    target = os.environ.get("HARNESS_PYTEST_RESULTS")
    if target:
        Path(target).write_text(json.dumps(_results, ensure_ascii=False), encoding="utf-8")
