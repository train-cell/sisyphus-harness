"""One command rebuilds the final report from the stored files (card M8.4).

`build_text` reads the stored files, checks every attempt against its registration and returns the
page. `write_page` writes it. Nothing here starts a program, a model or a network connection.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

from harness_eval.arena.journal import write_atomically

from harness_experiments.final.accounting import check_record_counts, check_result_counts
from harness_experiments.final.inputs import Inputs, read_inputs
from harness_experiments.final.page import MARK, render

PAGE = Path("docs/FINAL-REPORT.md")


def text_of(inputs: Inputs, now: datetime) -> str:
    """The page of inputs that were read, after every attempt of them was counted."""
    for result in inputs.results.values():
        check_result_counts(result)
    check_record_counts(inputs.record)
    return render(inputs, now)


def build_text(root: Path, now: datetime) -> str:
    """The page for the stored files under `root`, made at `now`."""
    return text_of(read_inputs(root), now)


def write_page(root: Path, out: Path, now: datetime) -> Path:
    write_atomically(out, build_text(root, now))
    return out


def without_mark(text: str) -> str:
    """The page with its one line of the time taken out, to compare two builds or a check."""
    return "\n".join(line for line in text.splitlines() if not line.startswith(MARK))
