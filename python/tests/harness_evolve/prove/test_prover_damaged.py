"""While a trial stands still, somebody changes what it has written down, or the world around it is
another one. The kernel, the arena and the gate are the real ones, and the driver is really killed
in between."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import signal
import subprocess
import time
from pathlib import Path

import pytest
from harness_eval.arena.journal import HEAD
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.propose import Proposal
from harness_evolve.prove.told import REGISTERED
from harness_protocol.client import KernelError
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import a_case, goes_live, held_tokens
from tests.harness_evolve.prove.prove_support import (
    PYTHON_FOLDER,
    SETTING,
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


@pytest.mark.parametrize("what", ["judge", "live version"])
def test_another_world_gives_no_second_try_when_the_new_version_has_run(
    bench: Bench, what: str
) -> None:
    """Nobody is to blame for it. But the numbers of the new version lie there, and whoever has seen
    them could change the judge each time that they are bad."""
    _killed_in(bench, "repair-0")
    if what == "judge":
        judge = bench.folder / "tree" / "python" / "harness_eval" / "arena" / "judge.py"
        judge.write_text(f"{judge.read_text('utf-8')}\n# another judge\n", encoding="utf-8")
        code = "REJECT_SCORER_CHANGED"
    else:
        goes_live(bench.desk, SETTING, bench.made.kept["candidate"]["candidate_sha256"])
        code = "REJECT_STALE_BASE"
    said = bench.prover().prove(bench.candidate_id)
    assert codes(said, "failed") == {code}
    kept = bench.candidate()
    assert (kept["candidate"]["status"], kept["is_untried"]) == ("undecided", False)
    # It has no other trial, and it does not come again under another name.
    folder = bench.trial_folder()
    wish: Json = json.loads((folder / REGISTERED).read_text("utf-8"))
    another_name = {**wish, "command_id": "again", "experiment_id": f"plan-{'0' * 64}"}
    with pytest.raises(KernelError) as refused:
        bench.desk.system.call("arena.register_experiment", another_name)
    assert refused.value.code == "ERR_TRIAL_KNOWN"
    if what == "judge":
        bench.desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
        other = bench.desk.propose(a_case(CONTEXT_LOSS))
        assert isinstance(other, Proposal), other
        assert other.artifact_id != bench.made.artifact_id, "the setting is not tried again"
    # The proposal says by then what the trial has really cost.
    again = bench.prover().prove(bench.candidate_id)
    assert {**again, "proposal": None} == {**said, "proposal": None}


def test_a_run_that_was_cut_off_is_not_made_again(bench: Bench) -> None:
    """Whoever does not like its numbers stops the driver and takes all attempts out of the journal,
    with a digest that fits. The same command would make every one of them once more."""
    run = _killed_in(bench, "repair-0", ended=3).parent
    made = len(attempts_in(bench.trial_folder()))
    header, *_ = (run / "attempts.jsonl").read_bytes().split(b"\n")
    (run / "attempts.jsonl").write_bytes(header + b"\n")
    head = {"lines": 1, "sha256": hashlib.sha256(header).hexdigest()}
    (run / "attempts.head").write_text(json.dumps(head, sort_keys=True) + "\n", encoding="utf-8")
    shutil.rmtree(run / "evidence")
    said = bench.prover().prove(bench.candidate_id)
    assert codes(said, "failed") == {"REJECT_EVIDENCE_CHANGED"}
    kept = bench.candidate()
    assert (kept["candidate"]["status"], kept["is_untried"]) == ("undecided", False)
    assert "that the kernel was told of" in kept["reason"]
    # The driver has noticed it at the first attempt.
    assert len(attempts_in(bench.trial_folder())) < made
    assert bench.prover().prove(bench.candidate_id) == said


def _all_of_it_counts_as_used(bench: Bench, set_aside: int) -> None:
    """Nobody can read any more how much the trial has used."""
    assert set_aside > 0
    assert held_tokens(bench.desk) == (0, set_aside)


def _killed_in(bench: Bench, run: str, ended: int = 1) -> Path:
    """In the middle of this run, after so many attempts have ended and one of them has solved its
    task. Gives the journal."""
    trials = bench.desk.home / "evals" / "trials"
    working = subprocess.Popen(another(bench), cwd=PYTHON_FOLDER, stdout=subprocess.DEVNULL)
    try:
        end = time.monotonic() + PATIENCE_S
        while not any(_is_there(place, ended) for place in _journals(trials, run)):
            assert time.monotonic() < end
            assert working.poll() is None
            time.sleep(0.02)
    finally:
        os.kill(working.pid, signal.SIGKILL)
        working.wait()
    [journal] = _journals(trials, run)
    return journal


def _is_there(journal: Path, ended: int) -> bool:
    """The runner writes a line first and its digest into the head after it. Before that nobody can
    see that somebody changed the line, so only lines that the head covers count here."""
    head = journal.with_name(HEAD)
    if not head.exists():
        return False
    covered = json.loads(head.read_bytes())["lines"]
    text = "\n".join(journal.read_text("utf-8").split("\n")[:covered])
    return SOLVED in text and text.count('"event": "end"') >= ended


def _journals(trials: Path, run: str) -> list[Path]:
    return list(trials.glob(f"*/{run}/attempts.jsonl"))


def _damage(journal: Path) -> None:
    text = journal.read_text(encoding="utf-8")
    damaged = text.replace(SOLVED, '"verdict": "failed"', 1)
    assert damaged != text
    journal.write_text(damaged, encoding="utf-8")
