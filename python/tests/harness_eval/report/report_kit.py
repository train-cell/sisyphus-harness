"""What the tests of the report share: a small repository with real tasks, and a real run on it."""

from __future__ import annotations

import shutil
from pathlib import Path

from harness_eval.graders import freeze
from harness_eval.report.recorded import Record
from harness_eval.report.runs import ARMS_FOLDER, Bench, make_record

REPO = Path(__file__).resolve().parents[4]
STORED = REPO / "evals" / "dev" / "arms" / "recorded"
REPORT = REPO / "docs" / "BENCHMARKS.md"
# The baseline solves the first and the third one and not the second. "worse" solves none of them.
SMALL = {"dev": ("none-limits-conflict", "py-invoice-rounding"), "frozen": ("ts-parse-bugfix",)}


def small_repository(root: Path) -> Path:
    for suite, tasks in SMALL.items():
        for task in tasks:
            kept = Path("evals") / suite / "tasks" / task
            shutil.copytree(REPO / kept, root / kept)
    shutil.copytree(
        REPO / ARMS_FOLDER, root / ARMS_FOLDER, ignore=shutil.ignore_patterns("recorded", "__*")
    )
    freeze(root, confirm=True)
    return root


def small_run(folder: Path) -> tuple[Bench, Record]:
    """The whole protocol with the real runner and the real graders, once for each task and arm."""
    bench = Bench(
        small_repository(folder / "repository"),
        folder / "runs",
        tell=lambda text: None,  # intentionally empty: nobody reads along in a test
        tmp_base=folder / "tmp",
    )
    return bench, make_record(bench, repetitions=1, earlier_repetitions=1)
