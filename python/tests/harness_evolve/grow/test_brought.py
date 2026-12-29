"""A tool pack that a person brings (plan §12, addition, §10.3): its whole trial is paid before it
waits, and one that no trial could show anything of is no proposal. The kernel, the store, the kit
and the program of the pack are the real ones."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.gate.trial import FIX
from harness_evolve.errors import EvolveFailure
from harness_evolve.propose.runs import asks_for, close
from harness_evolve.switches import PROPOSE
from tests.harness_evolve.grow.brought_support import (
    CASE,
    PACK,
    bringer,
    laid,
    of_the_template,
    with_cases,
)
from tests.harness_evolve.grow.grow_support import staged
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import (
    Desk,
    dollars_of_the_day,
    held_tokens,
    runs_of,
    whole_comparison,
    whole_trial,
)
from tests.harness_protocol.client_support import REPO_ROOT


def versions(desk: Desk) -> list[Path]:
    return [*(desk.home / "store" / "artifacts").glob(f"{PACK}/versions/*")]


def test_the_look_says_what_the_whole_trial_may_use_and_writes_nothing(desk: Desk) -> None:
    said = bringer(desk, usd_per_mtok=2.0).look()
    tokens = whole_comparison(30_000)
    assert said == {
        **{"examples": 12, "needed": 12, "can_be_tried": True, "attempts": whole_trial(FIX)},
        **{"tokens": tokens, "usd": pytest.approx(tokens * 2.0 / 1e6), "days": 14},
    }
    assert (staged(desk), runs_of(desk), versions(desk)) == ([], {}, [])


@pytest.mark.parametrize(
    ("cases", "examples"),
    [
        (lambda one: one, 12),
        # The same question twice is one example.
        (lambda one: {**one, "input": {"tool": "sum", "args": {"numbers": [1]}}}, 1),
        # Without its answer nobody can say whether a task went right.
        (lambda one: {name: one[name] for name in ("case_id", "input")}, 0),
        # When every answer is the same, the form that the task shows is the answer itself.
        (lambda one: {**one, "answer": {"result": 1}}, 0),
        (lambda one: {**one, "input": "sum 1 2"}, 0),
        (lambda one: {**one, "input": {**one["input"], "tool": "another"}}, 0),
    ],
)  # fmt: skip
def test_only_a_case_that_shows_something_is_an_example(
    desk: Desk, cases: object, examples: int
) -> None:
    assert callable(cases)
    kept = json.loads(of_the_template()["cases.json"])
    changed = {**kept, "positive": [cases(one) for one in kept["positive"]]}
    said = bringer(desk, of_the_template(cases=json.dumps(changed))).look()
    assert (said["examples"], said["can_be_tried"]) == (examples, examples == 12)


def test_a_yes_stores_the_pack_with_the_money_for_its_whole_trial(desk: Desk) -> None:
    said = bringer(desk).bring()
    [candidate] = staged(desk)
    assert said == {
        **{"candidate_id": candidate["candidate_id"], "passed": True, "code": None},
        "reasons": [],
    }
    assert (candidate["artifact_id"], candidate["cluster_id"]) == (PACK, CASE)
    assert (candidate["mode"], candidate["trust_ring"]) == ("organic_growth", "ring_2b")
    # What the prover asks before it begins. Without it no trial begins, ever.
    asks = asks_for(desk.system, said["candidate_id"])
    assert asks is not None
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
    assert dollars_of_the_day(desk) == 0

    [kept] = desk.candidates()
    contract = kept["contract"]
    fixed = [one["task_id"] for one in contract["expected_fixes"]]
    assert fixed == [f"{CASE}-{number}" for number in range(1, 13)]
    assert contract["weakness"].endswith("with the licence MIT.")
    assert kept["economics"]["trial_cost_tokens"] == whole_comparison(30_000)
    assert kept["economics"]["trial_cost_usd"] == 0
    # Nobody of ours has written it, and it is in use nowhere.
    listed = desk.system.call("store.list_artifacts", {"limit": 50})["items"]
    assert [one["current_sha256"] for one in listed if one["artifact_id"] == PACK] == [None]


def test_the_same_call_again_goes_on_and_pays_nothing_twice(desk: Desk) -> None:
    first = bringer(desk).bring()
    again = bringer(desk).bring()
    assert again == first
    assert len(staged(desk)) == 1
    assert held_tokens(desk) == (whole_comparison(30_000), 0)


def test_a_pack_with_too_few_examples_is_no_proposal(desk: Desk) -> None:
    assert bringer(desk, with_cases(11)).look()["can_be_tried"] is False
    with pytest.raises(EvolveFailure) as caught:
        bringer(desk, with_cases(11)).bring()
    assert caught.value.code == "ERR_NO_EXAMPLES"
    assert (staged(desk), runs_of(desk), versions(desk)) == ([], {}, [])


def test_nothing_is_set_aside_while_nobody_would_try_it(desk: Desk) -> None:
    desk.work.switch(PROPOSE, False)
    with pytest.raises(EvolveFailure) as caught:
        bringer(desk).bring()
    assert caught.value.code == "ERR_EVOLVE_OFF"
    assert (staged(desk), runs_of(desk)) == ([], {})


def test_a_limit_of_the_owner_is_a_no_with_its_reason_and_leaves_nothing(desk: Desk) -> None:
    desk.budget(day={"max_tokens": 1_000_000})
    said = bringer(desk, language="el").bring()
    assert (said["passed"], said["candidate_id"], said["code"]) == (False, None, "ERR_BUDGET")
    assert "όριο" in said["reasons"][0] or "tokens" in said["reasons"][0], said
    assert (staged(desk), versions(desk)) == ([], [])
    assert set(runs_of(desk).values()) <= {"cancelled"}
    assert held_tokens(desk) == (0, 0)


def test_a_pack_that_the_kit_refuses_gives_its_money_back(desk: Desk) -> None:
    entry = of_the_template()["entry.mjs"].decode()
    needed = 'if (args.numbers.length > 50) throw refuse("ERR_TOO_MANY");'
    assert needed in entry
    said = bringer(desk, of_the_template(entry=entry.replace(needed, ""))).bring()
    assert (said["passed"], said["code"]) == (False, None)
    assert "n-6" in " ".join(said["reasons"])
    [candidate] = staged(desk)
    assert candidate["status"] == "rejected"
    assert held_tokens(desk) == (0, 0)


def test_a_proposal_that_nobody_can_pay_makes_room_for_one_that_somebody_can(desk: Desk) -> None:
    """As every `plugin add` before this one has left it: the version waits, and its run is over."""
    first = bringer(desk).bring()
    asks = asks_for(desk.system, first["candidate_id"])
    assert asks is not None
    close(desk.system, desk.home, asks, "the addition has gone to the gate")
    assert held_tokens(desk) == (0, 0)
    # A second trial of the same part on one day is a rule of the owner, and not what is asked here.
    desk.limits(cooldown_hours=0)

    second = bringer(desk).bring()
    assert second["passed"] is True, second
    assert second["candidate_id"] != first["candidate_id"]
    states = {one["candidate_id"]: one["status"] for one in staged(desk)}
    # Nothing was found against it.
    assert states[first["candidate_id"]] == "undecided"
    assert held_tokens(desk) == (whole_comparison(30_000), 0)


@pytest.mark.parametrize("words", [["--look"], []])
def test_the_command_says_it_as_json(desk: Desk, words: list[str]) -> None:
    place = laid(desk, of_the_template())
    command = [sys.executable, "-m", "harness_evolve.grow", "add", "--app-home", str(desk.home)]
    done = subprocess.run(
        [*command, "--what", str(place), *words],
        cwd=REPO_ROOT / "python", capture_output=True, text=True, check=False, timeout=300,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    said: Json = json.loads(done.stdout)
    assert said["can_be_tried" if words else "passed"] is True


@pytest.mark.parametrize(
    "wrong",
    [
        *({"usd_per_mtok": -1}, {"language": "fr"}, {"manifest": None}),
        # What is put right belongs to a version in use, and a newer version has to name it.
        *({"live": "a" * 64}, {"fixed": [{"input": {}, "answer": 1}]}),
        {"live": "a" * 64, "fixed": [{"answer": 1}]},
    ],
)
def test_a_file_that_does_not_say_what_is_brought_is_refused(desk: Desk, wrong: Json) -> None:
    with pytest.raises(EvolveFailure) as caught:
        bringer(desk, **wrong).look()
    assert caught.value.code == "ERR_BROUGHT"


def test_files_that_are_not_those_of_the_manifest_are_refused(desk: Desk) -> None:
    made = laid(desk, of_the_template())
    (desk.home / "candidates" / "plugin-1" / "entry.mjs").write_text("// another program")
    from harness_evolve.grow.brought import Bringer, brought_in

    with pytest.raises(EvolveFailure) as caught:
        Bringer(desk.system, desk.home, desk.clock, brought_in(made))
    assert caught.value.code == "ERR_BROUGHT"
