"""A critic that is asked and gives no answer. The kernel, the trial and the gate are the real ones,
and the critic is a real program that really fails. A trial that comes to its critic by itself has
some 850 attempts, so here the prover is asked at that point of a trial that has only begun."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from harness_eval.gate.decide import decide
from harness_evolve.prove import CommandCritic
from tests.harness_eval.gate.gate_kit import POLICY, both, saving_trial
from tests.harness_evolve.prove.prove_support import Bench, bench, killed
from tests.harness_evolve.prove.test_waits import NOBODY_ASKED, UNSEEN

__all__ = ["bench"]
WHY = "somebody else measures here (ERR_UNAVAILABLE)"
# Each start leaves one letter behind.
TELLS = "import sys; open(sys.argv[1], 'a').write('x'); sys.exit(sys.argv[2])"
# Each start has the next of these reasons to fail. With an empty one it gives an answer.
NEXT = """import pathlib, sys
place, whys = pathlib.Path(sys.argv[1]), sys.argv[2:-2]
marks = place.read_text() if place.exists() else ""
place.write_text(marks + "x")
sys.exit(whys[len(marks)] or 0)"""


@pytest.mark.parametrize("why", [WHY, ""])
def test_a_critic_that_gives_no_answer_is_named_with_its_reason(
    bench: Bench, tmp_path: Path, why: str
) -> None:
    killed(bench, "arena.record_run", "before")
    mark = tmp_path / "asked"
    program = TELLS if why else TELLS.replace("sys.argv[2]", "0")
    prover = bench.prover(CommandCritic([sys.executable, "-c", program, str(mark), why]))
    name = bench.candidate_id
    work = prover._declared(prover._candidate(name), *prover._money(name))
    # What the gate says of a trial that has passed everything until then.
    passed = decide(both(UNSEEN, NOBODY_ASKED)(saving_trial()), POLICY)
    assert "critic" not in prover._waiting(name)

    prover._ask_critic(work, {"decision": passed.to_json()})
    assert mark.read_text(encoding="utf-8") == "x"
    said = prover._waiting(name)
    assert said.get("critic") == (why or None)
    # That is no word of the gate, and the trial stays open.
    assert said["proposal"]["candidate"]["status"] == "evaluating"


def test_every_reason_is_kept_once_and_an_answer_takes_them_away(
    bench: Bench, tmp_path: Path
) -> None:
    """The second start of a critic can fail for another reason than the first one, and only the
    first one says what a person can do about it."""
    killed(bench, "arena.record_run", "before")
    long = "the change is too long for the critic (ERR_CRITIC_NEEDS_OWNER)"
    whys = [long, WHY, WHY, ""]
    program = [sys.executable, "-c", NEXT, str(tmp_path / "asked"), *whys]
    prover = bench.prover(CommandCritic(program))
    name = bench.candidate_id
    work = prover._declared(prover._candidate(name), *prover._money(name))
    passed = {"decision": decide(both(UNSEEN, NOBODY_ASKED)(saving_trial()), POLICY).to_json()}
    told = []
    for _ in whys:
        prover._ask_critic(work, passed)
        told.append(prover._waiting(name).get("critic"))
    assert told == [long, f"{long}; then {WHY}", f"{long}; then {WHY}", None]
