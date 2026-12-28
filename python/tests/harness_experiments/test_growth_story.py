"""G1 (plan §11.5) with the real kernel, observer, `grow`, kit, sandbox and command line, up to the
trials. A trial of the size of the repository takes hours: `run g1` plays both.

stands in: the models (`evals/experiments/g1/`). In the second half also the word of the gate, which
the function of the kernel writes down without a trial behind it (`the_gate_says_yes`).
"""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_evolve.grow import words
from harness_experiments.kernel import kernel_binary, serving
from harness_experiments.pilot.gaps import Gap, load_gaps
from harness_experiments.pilot.growing import Growing
from harness_experiments.pilot.grown import NEEDED, RIGHTS, faults_in, of_growth
from harness_experiments.pilot.learning import Bench
from harness_experiments.pilot.person import Json, Person
from harness_experiments.pilot.summary import G1
from tests.harness_experiments.pilot_support import a_bench, the_gate_says_yes

# In a canary one of five tasks has the new version. So many are enough in all but one of 7,000
# runs.
MOST_TASKS = 40


def test_from_the_gap_to_the_question_and_no_further(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gaps = load_gaps()
    with a_bench(tmp_path, monkeypatch) as bench:
        story, folder = Growing(gaps, bench), bench.out / G1
        end = story.tell()
        found = of_growth(gaps, end, folder)
        assert faults_in(found) == [] and found["ok"] is True
        _is_as_the_plan_wants_it(found)
        # A second start does nothing again.
        assert Growing(gaps, bench).tell() == end

        # Now somebody has written a yes of the gate, and there was no trial.
        for name in ("grown", "one-protected"):
            shown = end["packs"][name]["shown"]["proposal"]["candidate"]
            the_gate_says_yes(folder, shown, f"word-{name}")
        (folder / "steps" / "end.json").unlink()
        waits = story.tell()
        assert waits["packs"]["grown"]["shown"]["proposal"]["candidate"]["status"] == (
            "awaiting_approval"
        )
        assert waits["in_use"] == []
        new = waits["packs"]["grown"]["new_run"]
        assert (new["is_offered"], new["is_answered"]) == (False, False)
        # The person can read what a yes gives away, and how it goes away again.
        card = " ".join(waits["packs"]["grown"]["card"].split())
        for said in ("count_lines", "Δεν βλέπει κανένα αρχείο σου", "644 tokens", "process_exec"):
            assert said in card
        # A yes without a trial is no G1, and one of the packs had to be refused.
        faults = " | ".join(faults_in(of_growth(gaps, waits, folder)))
        assert "protected tasks got worse" in faults
        assert "it ended with awaiting approval" in faults

        # The same look finds the pack as soon as the person has said yes.
        _is_seen_in_use(bench, gaps.all[0], end)


def _is_as_the_plan_wants_it(found: Json) -> None:
    grown, few, rights, harmed = found["packs"]
    # The look for what is there already comes before any model is asked, in the words of the
    # person.
    looked, asking = words.LOOKED[1], words.ASKING[1].split("{", 1)[0]
    assert grown["steps"][0].startswith(looked) and grown["steps"][1].startswith(asking)
    assert grown["tasks"] == 3
    assert grown["got"] == harmed["got"] == {"status": "staged", "code": None}
    assert (few["got"], rights["got"]) == (few["wanted"], rights["wanted"])
    assert grown["rights"] == RIGHTS
    cases = found["tests"]["cases"]
    own = [one for one in cases if one["by"] == "the model"]
    assert len(own) == NEEDED and len(cases) > 2 * NEEDED
    # Each check that is gone is noticed by the kit, and for one input at least the program would
    # then have given an answer as if nothing was wrong.
    assert len(found["tests"]["wrong_programs"]) == 10
    assert sum("answers" in one["then"] for one in own) >= 1


def _is_seen_in_use(bench: Bench, gap: Gap, end: Json) -> None:
    folder = bench.out / G1
    name = end["packs"][gap.id]["shown"]["proposal"]["candidate"]["candidate_id"]
    story = Growing(load_gaps(), bench)
    with serving(folder / "home", bench.base, kernel_binary(("debug",))) as (home, system):
        person = Person(home, system, folder / "person", kernel_binary(("debug",)))
        person.says("evolve", "approve", name, "--yes")
        seen = {"is_offered": False, "is_answered": False}
        for _ in range(MOST_TASKS):
            person.engine("rollout")
            new = story.works_on(person, gap)
            seen = {what: seen[what] or new[what] for what in seen}
            if all(seen.values()):
                break
        assert seen == {"is_offered": True, "is_answered": True}
