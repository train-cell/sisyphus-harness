"""From a case to a proposal, with a real kernel (plan §10.1 steps 3, 4 and 11, §10.6, H10)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import textwrap
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.gate.trial import FIX
from harness_evolve.economics.amounts import Tokens
from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.cases import CHECK_INPUT, EXPLAIN, GROW, LEARN, Case
from harness_evolve.observe.diagnose import (
    CONTEXT_LOSS,
    FAILED_VERIFICATION,
    MISSING_INPUT,
    MODEL_LIMIT,
    PERMISSION_DENIED,
    WRONG_PROJECT,
    WRONG_TOOL,
)
from harness_evolve.propose import NoProposal, Proposal
from harness_evolve.propose.operators import parts_for
from harness_evolve.propose.part import of_model
from harness_evolve.switches import FITTING
from harness_protocol.client import KernelClient
from tests.harness_evolve.observe.evolve_support import PROPOSE, Json, Task
from tests.harness_evolve.propose.propose_support import (
    Desk,
    a_case,
    dollars_of_the_day,
    held_tokens,
    locked,
    runs_of,
    shown,
    taught,
    using,
    whole_comparison,
    whole_trial,
)
from tests.harness_memory.memory_support import PATIENCE_S

SMALL = of_model("small")
PYTHON_FOLDER = Path(__file__).parents[3]


def test_a_case_becomes_one_change_with_its_whole_contract(desk: Desk) -> None:
    case = a_case(CONTEXT_LOSS, 3)
    made = desk.propose(case)
    assert isinstance(made, Proposal), made
    assert made.artifact_id == f"context.for-{SMALL}"
    [kept] = desk.candidates()
    # The kernel knows the tasks that went wrong, so the change need not pay for itself.
    assert made.kept == kept | {"no_exemption": None}
    candidate, contract, economics = kept["candidate"], kept["contract"], kept["economics"]
    assert (candidate["status"], candidate["mode"], candidate["trust_ring"]) == (
        "staged",
        "organic_growth",
        "ring_2a",
    )
    assert contract["weakness"].startswith("Σε 3 ανεξάρτητες δουλειές")
    assert contract["change"].startswith("Συντόμευε μια συζήτηση όταν γεμίσει το 90%")
    assert [fix["task_id"] for fix in contract["expected_fixes"]] == ["case-one"]
    assert contract["expected_risks"][0]["task_id"] == "case-two"
    assert len(contract["expected_risks"]) == 3
    assert (contract["expected_cost_delta"], contract["expected_time_delta"]) == (None, None)
    assert "store.archive_organ" in contract["undo"][0]["action"]
    assert economics["exempt_reason"] == "correctness"
    assert (economics["trial_cost_minutes"], economics["measured_saving_30d_tokens"]) == (2, None)
    assert kept["authors"] == []
    # The whole trial that the gate asks for is set aside, with room for an ordinary task each time.
    spent = desk.system.call(
        "guards.check_budget",
        {
            "run_id": made.run_id,
            "lease_epoch": 0,
            "attempt": 1,
            "provider_id": "unknown",
            "tokens_high": 0,
            "cost_usd_high": 0.0,
        },
    )
    assert spent["run"]["reserved_tokens"] == whole_trial(FIX) * 30_000
    # What is in use has not changed.
    assert desk.system.call("store.check_drift", {"artifact_id": made.artifact_id})["live"] is None
    assert not list((desk.home / "candidates").iterdir())


def test_a_case_that_the_kernel_has_not_seen_has_to_pay(desk: Desk) -> None:
    case = a_case(CONTEXT_LOSS)
    made = desk.proposer().propose(case, shown(case))
    assert isinstance(made, Proposal), made
    assert "no task that went wrong" in made.kept["no_exemption"]
    assert "exempt_reason" not in made.kept["economics"]


def test_in_english_for_an_english_case(desk: Desk) -> None:
    made = desk.propose(a_case(WRONG_PROJECT, language="en"))
    assert isinstance(made, Proposal)
    contract = made.kept["contract"]
    texts = [contract["weakness"], contract["change"], contract["undo"][0]["action"]]
    texts += [one["outcome"] for one in contract["expected_fixes"]]
    texts += [one["risk"] for one in contract["expected_risks"]]
    assert all(text.isascii() or "“" in text for text in texts), texts
    assert contract["weakness"] == (
        "In 2 independent tasks of the last 30 days: the work was done in the wrong project."
    )


@pytest.mark.parametrize(
    ("step", "cause", "word"),
    [
        (CHECK_INPUT, MISSING_INPUT, "Κάτι έλειπε"),
        (EXPLAIN, PERMISSION_DENIED, "ποτέ περισσότερα δικαιώματα"),
        (GROW, "capability_gap", "Λείπει μια δυνατότητα"),
        (LEARN, "repeated_work", "skill"),
    ],
)
def test_what_no_change_can_cure_gives_none_and_says_what_helps(
    desk: Desk, step: str, cause: str, word: str
) -> None:
    case = a_case(cause, next_step=step)
    for artifact_id in (None, "rule.for-everybody"):
        answer = desk.propose(case, artifact_id=artifact_id)
        assert isinstance(answer, NoProposal)
        assert (answer.code, word in answer.reason) == (step, True)
    assert desk.candidates() == []
    assert runs_of(desk) == {}


def test_a_case_that_nobody_can_show_again_is_only_watched(desk: Desk) -> None:
    case = a_case(CONTEXT_LOSS)
    answer = desk.proposer().propose(case, shown(case, wrong=()))
    assert isinstance(answer, NoProposal)
    assert (answer.code, "it goes right now" in answer.reason) == ("not_shown", True)
    with pytest.raises(EvolveFailure, match="ERR_CASE"):
        desk.proposer().propose(case, shown(a_case(WRONG_TOOL)))
    with pytest.raises(EvolveFailure, match="ERR_PART"):
        desk.propose(case, artifact_id="skill.greek-text")


def test_a_rejected_change_is_not_proposed_again_and_the_next_one_is(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=100)
    case = a_case(WRONG_PROJECT)
    seen = []
    for _ in range(2):
        made = desk.propose(case)
        assert isinstance(made, Proposal), made
        seen.append(made.change)
        wish: Json = {"candidate_id": made.candidate_id, "reason": "έκανε ένα τεστ χειρότερο"}
        desk.owner.call("promotion.reject", wish)
    assert len(set(seen)) == 2
    last = desk.propose(case)
    assert isinstance(last, NoProposal)
    assert last.code == "nothing_left"
    assert all(change in last.reason for change in seen)
    assert "έκανε ένα τεστ χειρότερο" in last.reason
    # Told in the other language it is the same change.
    english = desk.propose(replace(case, language="en"))
    assert isinstance(english, (Proposal, NoProposal))
    if isinstance(english, Proposal):
        assert english.change not in seen


def test_a_line_that_failed_for_one_model_is_not_proposed_for_another_one(desk: Desk) -> None:
    """Each model has parts of its own, and for the kernel the same new line is the same change
    under any name. Whoever proposes it all the same is refused, night after night."""
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    first, second = (a_case("wrong_tool", model_id=name) for name in ("one", "two"))
    made = desk.propose(first)
    assert isinstance(made, Proposal), made
    # As long as it is tried for the first model, too.
    assert _change_of(desk, second) not in (None, made.change)
    desk.owner.call("promotion.reject", {"candidate_id": made.candidate_id, "reason": "όχι"})
    other = desk.propose(second)
    assert isinstance(other, Proposal), other
    assert other.change != made.change
    desk.owner.call("promotion.reject", {"candidate_id": other.candidate_id, "reason": "όχι"})
    for case in (first, second):
        assert not desk.proposer().knows_a_change(case)
        assert _change_of(desk, case) is None


def _change_of(desk: Desk, case: Case) -> str | None:
    draft = next(desk.proposer()._drafts(case, parts_for(case), []), None)
    return None if draft is None else draft.what


def test_an_open_change_is_waited_for_and_the_next_part_gets_its_turn(desk: Desk) -> None:
    desk.limits(cooldown_hours=24, max_per_cluster=3, max_per_day=12)
    case = a_case(CONTEXT_LOSS)
    first, second = desk.propose(case), desk.propose(case)
    assert isinstance(first, Proposal)
    assert isinstance(second, Proposal)
    assert (first.artifact_id, second.artifact_id) == (f"context.for-{SMALL}", f"rule.for-{SMALL}")
    third = desk.propose(case)
    assert isinstance(third, NoProposal)
    assert third.code == "nothing_left"
    assert first.candidate_id in third.reason


def test_a_part_rests_for_a_day_and_a_case_has_three_trials(desk: Desk) -> None:
    case = a_case(WRONG_PROJECT)
    first = desk.propose(case)
    assert isinstance(first, Proposal)
    wish: Json = {"candidate_id": first.candidate_id, "reason": "no better"}
    desk.owner.call("promotion.reject", wish)
    again = desk.propose(case)
    assert isinstance(again, NoProposal)
    assert (again.code, "24 hours" in again.reason) == ("rests", True)
    # Nothing is left open, not of the decided trial and not of the one that did not begin.
    assert list(runs_of(desk).values()) == ["cancelled"] * 4
    assert held_tokens(desk) == (0, 0)
    desk.limits(cooldown_hours=0, max_per_cluster=1, max_per_day=12)
    limit = desk.propose(case)
    assert isinstance(limit, NoProposal)
    assert (limit.code, "had its 1 trials" in limit.reason) == ("rests", True)


def test_a_comparison_that_does_not_fit_is_queued_and_costs_no_trial(desk: Desk) -> None:
    desk.budget(day={"max_tokens": 50_000})
    case = a_case(CONTEXT_LOSS)
    answer = desk.propose(case)
    assert isinstance(answer, NoProposal)
    assert (answer.code, "δεν ξεκίνησε τίποτα" in answer.reason) == ("queued", True)
    assert desk.candidates() == []
    assert set(runs_of(desk).values()) == {"cancelled"}
    desk.budget(day={"max_tokens": 100_000_000})
    # The trial that did not begin was not counted, so there is no pause of a day.
    assert isinstance(desk.propose(case), Proposal)


def test_what_does_not_pay_waits_and_nothing_is_begun(desk: Desk) -> None:
    answer = desk.propose(a_case(MODEL_LIMIT, 5))
    assert isinstance(answer, NoProposal)
    assert answer.code == "waits"
    assert "περιπτώσεις παραπάνω από τις 5" in answer.reason
    assert answer.worth is not None
    assert not answer.worth.goes
    assert runs_of(desk) == {}


def test_what_saves_more_than_it_costs_goes_and_says_no_exception(desk: Desk) -> None:
    desk.work.switch(FITTING)
    made = desk.propose(a_case(MODEL_LIMIT, 2_300))
    assert isinstance(made, Proposal), made
    economics = made.kept["economics"]
    assert "exempt_reason" not in economics
    assert economics["expected_saving_30d_tokens"] == 2_300_000
    # What it will probably cost decides whether it goes, and the kernel hears the same number. The
    # budget holds the most that it may cost.
    probable = whole_trial("tokens") * 1_000
    assert probable < 2_300_000
    assert made.worth.costs.trial.tokens == Tokens(probable)
    assert economics["trial_cost_tokens"] == probable
    assert held_tokens(desk) == (whole_trial("tokens") * 30_000, 0)
    assert economics["expected_saving_30d_usd"] == 0


def test_small_tasks_of_a_person_leave_room_for_an_ordinary_one(desk: Desk) -> None:
    """The open suites have larger tasks than those in which the weakness was seen."""
    desk.budget(day={"max_cost_usd": 1_000})
    case = using(a_case(CONTEXT_LOSS), 3_239)
    dear = tuple(replace(one, cost_usd=0.01) for one in case.occasions)
    made = desk.propose(replace(case, occasions=dear))
    assert isinstance(made, Proposal), made
    assert held_tokens(desk) == (whole_comparison(30_000), 0)
    # What is probable stays what was seen, and the kernel hears that. The money that is set aside
    # grows with the tokens.
    assert made.worth.costs.trial.tokens == Tokens(whole_comparison(3_239))
    seen = whole_trial(FIX) * 0.01
    assert made.kept["economics"]["trial_cost_usd"] == pytest.approx(seen)
    assert dollars_of_the_day(desk) == pytest.approx(seen * 30_000 / 3_239)


def test_a_large_task_is_set_aside_as_it_was_seen(desk: Desk) -> None:
    made = desk.propose(using(a_case(CONTEXT_LOSS), 40_000))
    assert isinstance(made, Proposal), made
    assert held_tokens(desk) == (whole_comparison(40_000), 0)
    assert made.worth.costs.trial.tokens == Tokens(whole_comparison(40_000))


def test_the_switches_of_the_owner_hold(desk: Desk) -> None:
    case = a_case(CONTEXT_LOSS)
    desk.switches(True, False)
    answer = desk.propose(case)
    assert isinstance(answer, NoProposal)
    assert answer.code == "off"
    assert desk.candidates() == []
    desk.switches(True, True)
    desk.work.switch(PROPOSE, False)
    with pytest.raises(EvolveFailure, match="ERR_EVOLVE_OFF"):
        desk.propose(case)
    desk.work.switch(PROPOSE, True)
    assert isinstance(desk.propose(case), Proposal)


def test_the_provider_is_the_one_of_the_newest_task(desk: Desk) -> None:
    run_id = desk.work.run("Διόρθωσε το", Task(model="small"))
    case = a_case(CONTEXT_LOSS)
    case = replace(case, occasions=(case.occasions[0], replace(case.occasions[1], run_id=run_id)))
    made = desk.propose(case)
    assert isinstance(made, Proposal)
    ask: Json = {
        "run_id": made.run_id,
        "lease_epoch": 0,
        "attempt": 1,
        "provider_id": "local",
        "tokens_high": 0,
        "cost_usd_high": 0.0,
    }
    assert desk.system.call("guards.check_budget", ask)["provider_day"]["reserved_tokens"] > 0


PROPOSES = """
    import json, sys
    from pathlib import Path
    from harness_evolve.clock import SystemClock
    from harness_evolve.propose import Proposer
    from harness_protocol.client import KernelClient
    from tests.harness_evolve.propose.propose_support import a_case, shown

    case = a_case(sys.argv[2])
    with KernelClient.connect(Path(sys.argv[1]), "system") as system:
        print("ready", flush=True)
        sys.stdin.readline()
        answer = Proposer(system, Path(sys.argv[1]), SystemClock()).propose(
            case, shown(case), artifact_id=sys.argv[3])
    print(json.dumps([type(answer).__name__, getattr(answer, "code", None)]))
"""


@pytest.mark.parametrize("causes", [(CONTEXT_LOSS, CONTEXT_LOSS), (CONTEXT_LOSS, WRONG_TOOL)])
def test_two_processes_make_one_proposal_for_one_part(desk: Desk, causes: tuple[str, str]) -> None:
    artifact_id = f"rule.for-{SMALL}"
    command = [sys.executable, "-c", textwrap.dedent(PROPOSES), str(desk.home)]
    both = [
        subprocess.Popen(
            [*command, cause, artifact_id],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            cwd=PYTHON_FOLDER,
        )
        for cause in causes
    ]
    try:
        for one in both:
            assert one.stdout is not None
            assert one.stdout.readline() == "ready\n"
        for one in both:
            assert one.stdin is not None
            one.stdin.write("go\n")
            one.stdin.flush()
        said = [json.loads(one.communicate(timeout=PATIENCE_S)[0]) for one in both]
    finally:
        for one in both:
            one.kill()
            one.wait()
    kinds = sorted(name for name, _ in said)
    assert kinds == ["NoProposal", "Proposal"], said
    assert len(desk.candidates()) == 1
    code = next(code for name, code in said if name == "NoProposal")
    assert code in ("busy", "nothing_left", "rests", "refused"), said


def test_a_part_that_somebody_holds_is_left_alone(desk: Desk) -> None:
    held: Json = {
        "locks": [{"kind": "artifact", "name": f"context.for-{SMALL}"}],
        "owner": "somebody",
    }
    with KernelClient.connect(desk.home, "system") as other:
        other.call("guards.acquire_lock", held)
        answer = desk.propose(a_case(CONTEXT_LOSS))
        assert isinstance(answer, NoProposal)
        assert answer.code == "busy"
    assert isinstance(desk.propose(a_case(CONTEXT_LOSS)), Proposal)


def test_checks_that_fail_ask_first_for_the_skill(desk: Desk) -> None:
    desk.work.switch(FITTING)
    made = desk.propose(a_case(FAILED_VERIFICATION))
    assert isinstance(made, Proposal)
    assert (made.artifact_id, made.kept["candidate"]["organ_kind"]) == (
        "skill.fix-failing-test",
        "skill_hook",
    )
    stored = desk.home / "store" / "artifacts" / made.artifact_id
    assert stored.is_dir()


def test_a_skill_that_its_person_has_locked_is_left_alone_until_it_is_let_go(desk: Desk) -> None:
    desk.work.switch(FITTING)
    case = a_case(FAILED_VERIFICATION)
    locked(desk, "skill.fix-failing-test", True)
    held = desk.propose(case, artifact_id="skill.fix-failing-test")
    assert isinstance(held, NoProposal)
    assert "το skill.fix-failing-test είναι κλειδωμένο" in held.reason
    # Nothing was tried for it and nothing was paid.
    assert (desk.candidates(), runs_of(desk)) == ([], {})

    locked(desk, "skill.fix-failing-test", False)
    made = desk.propose(case, artifact_id="skill.fix-failing-test")
    assert isinstance(made, Proposal)
    assert made.artifact_id == "skill.fix-failing-test"


def test_beside_a_locked_skill_the_next_part_gets_its_turn(desk: Desk) -> None:
    desk.work.switch(FITTING)
    locked(desk, "skill.fix-failing-test", True)
    made = desk.propose(a_case(FAILED_VERIFICATION))
    assert isinstance(made, Proposal)
    assert made.artifact_id.startswith("rule.for-")


def test_a_task_that_nobody_has_counted_is_not_free(desk: Desk) -> None:
    case = a_case(CONTEXT_LOSS)
    one, other = case.occasions
    case = replace(case, occasions=(replace(one, tokens=10), replace(other, tokens=None)))
    made = desk.propose(case)
    assert isinstance(made, Proposal), made
    assert held_tokens(desk) == (whole_comparison(30_000), 0)


def test_a_proposal_that_nobody_can_read_holds_its_own_part_only(desk: Desk) -> None:
    desk.limits(cooldown_hours=0, max_per_cluster=20, max_per_day=20)
    case = a_case(CONTEXT_LOSS)
    # So much was taught that not all of it has room: then the rules know two changes of a setting.
    taught(desk, "long", ["Γράψε πρώτα το τεστ. " * 10] * 8)
    broken = desk.propose(case)
    assert isinstance(broken, Proposal), broken
    with desk.work.lab.stopped(), sqlite3.connect(desk.home / "state" / "ledger.sqlite") as ledger:
        ledger.execute("UPDATE evolution_candidates SET authors_json = '[{'")
    waits = desk.propose(case, artifact_id=broken.artifact_id)
    assert isinstance(waits, NoProposal)
    assert broken.candidate_id in waits.reason
    other = desk.propose(case)
    assert isinstance(other, Proposal), other
    assert other.artifact_id != broken.artifact_id
    wish: Json = {"candidate_id": broken.candidate_id, "reason": "χάλασε"}
    desk.owner.call("promotion.reject", wish)
    # The same change does not come again, also when nobody can read what it was.
    again = desk.propose(case, artifact_id=broken.artifact_id)
    assert isinstance(again, Proposal), again
    assert again.sha256 != broken.sha256
