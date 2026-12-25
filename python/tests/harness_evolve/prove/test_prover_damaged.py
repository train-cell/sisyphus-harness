"""Somebody changes what a trial has written down. The kernel, the arena and the gate are the real
ones, and the driver is really killed in between."""

from __future__ import annotations

import os
import signal
import subprocess
import time
from pathlib import Path

import pytest
from tests.harness_evolve.propose.propose_support import held_tokens
from tests.harness_evolve.prove.prove_support import (
    PYTHON_FOLDER,
    Bench,
    another,
    attempts_in,
    bench,
    codes,
    killed,
)
from tests.harness_memory.memory_support import PATIENCE_S

__all__ = ["bench"]
SOLVED = '"verdict": "solved"'


def test_before_the_new_version_did_anything_the_change_may_come_again(bench: Bench) -> None:
    """Nothing is known about it then. The driver asks for the switches once at its start and once
    before each attempt, so it is killed after the first one."""
    killed(bench, "guards.killswitch_status", "before", 3)
    assert len(attempts_in(bench.trial_folder())) == 1
    _damage(bench.trial_folder() / "usual-regression-0" / "attempts.jsonl")
    set_aside, _ = held_tokens(bench.desk)
    said = bench.prover().prove(bench.candidate_id)
    assert said["decision"] is None
    kept = bench.candidate()
    assert (kept["candidate"]["status"], kept["is_untried"]) == ("undecided", True)
    assert "ERR_JOURNAL_CHANGED" in kept["reason"]
    _all_of_it_counts_as_used(bench, set_aside)


@pytest.mark.parametrize("run", ["usual-regression-0", "repair-0"])
def test_a_damaged_trial_gives_no_second_try(bench: Bench, run: str) -> None:
    """Else somebody could damage each trial with bad numbers, until one is good by chance. It
    is no failed change either: nobody can say what the numbers were."""
    if run == "repair-0":
        journal = _killed_in(bench, run)
    else:
        killed(bench, "arena.register_experiment", "before")
        journal = bench.trial_folder() / run / "attempts.jsonl"
    _damage(journal)
    set_aside, _ = held_tokens(bench.desk)
    said = bench.prover().prove(bench.candidate_id)
    assert said["decision"]["decision"] == "reject"
    assert codes(said, "failed") == {"REJECT_EVIDENCE_CHANGED"}
    kept = bench.candidate()
    assert (kept["candidate"]["status"], kept["is_untried"]) == ("undecided", False)
    assert f"{run}: ERR_JOURNAL_CHANGED" in kept["reason"]
    _all_of_it_counts_as_used(bench, set_aside)
    # Asked again, nothing begins anew.
    made = len(attempts_in(bench.trial_folder()))
    assert bench.prover().prove(bench.candidate_id) == said
    assert len(attempts_in(bench.trial_folder())) == made


def _all_of_it_counts_as_used(bench: Bench, set_aside: int) -> None:
    """Nobody can read any more how much the trial has used."""
    assert set_aside > 0
    assert held_tokens(bench.desk) == (0, set_aside)


def _killed_in(bench: Bench, run: str) -> Path:
    """In the middle of this run, after an attempt has solved its task. Gives the journal."""
    trials = bench.desk.home / "evals" / "trials"
    working = subprocess.Popen(another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.DEVNULL)
    try:
        end = time.monotonic() + PATIENCE_S
        while not any(SOLVED in place.read_text("utf-8") for place in _journals(trials, run)):
            assert time.monotonic() < end
            assert working.poll() is None
            time.sleep(0.02)
    finally:
        os.kill(working.pid, signal.SIGKILL)
        working.wait()
    [journal] = _journals(trials, run)
    return journal


def _journals(trials: Path, run: str) -> list[Path]:
    return list(trials.glob(f"*/{run}/attempts.jsonl"))


def _damage(journal: Path) -> None:
    text = journal.read_text(encoding="utf-8")
    damaged = text.replace(SOLVED, '"verdict": "failed"', 1)
    assert damaged != text
    journal.write_text(damaged, encoding="utf-8")
