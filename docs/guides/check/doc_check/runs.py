"""Blocks that are run in a temporary home. Skeleton for the red run."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from doc_check.model import Block


@dataclass(frozen=True)
class RunResult:
    exit_code: int | None
    output: str
    home: Path
    timed_out: bool


def run_block(
    block: Block, program: list[str], cache: Path, timeout: float = 120.0, command: str = "sisyphus"
) -> list[str]:
    return []


def run_script(
    script: str,
    program: list[str],
    cache: Path,
    timeout: float = 120.0,
    command: str = "sisyphus",
) -> RunResult:
    return RunResult(exit_code=None, output="", home=Path("/nonexistent"), timed_out=False)
