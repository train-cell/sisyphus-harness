"""What the kernel itself holds fast when it asks the gate. The kernel, its installation, the trial
and the gate are the real ones."""

from __future__ import annotations

import re
import threading
from pathlib import Path

import pytest
from harness_eval.arena.finished import run_so_far
from harness_eval.arena.record import arena_runs
from harness_eval.gate.trial import FILE
from harness_evolve.propose.writer import Model
from harness_protocol.client import KernelClient, KernelError, Token
from tests.harness_evolve.observe.evolve_support import TEMPLATE, Json, Task, receipt_of
from tests.harness_evolve.propose.propose_support import measured
from tests.harness_evolve.prove.prove_support import Bench, bench, killed

__all__ = ["bench"]
CRITIC = Model("local", "judge", "rev-1", "Q4")


def _begun(bench: Bench) -> Json:
    """A trial whose driver has died before the kernel knew of a run. Gives what one asks about."""
    killed(bench, "arena.record_run", "before")
    folder = bench.trial_folder()
    assert (folder / FILE).is_file()
    return {"candidate_id": bench.candidate_id, "experiment_id": folder.name}


def _check(said: Json, name: str) -> Json:
    [found] = [one for one in said["decision"]["checks"] if one["check"] == name]
    return dict(found)


@pytest.mark.parametrize(
    ("old", "new"), [('"most_letters": 60000', '"most_letters": 60001'), ("\n}", "\n}\n\n")]
)
def test_a_gate_with_other_rules_than_its_kernel_decides_nothing(
    bench: Bench, old: str, new: str
) -> None:
    """The gate reads its rules from a file, and the kernel has them built in. One letter more in
    the file is enough, even when it says the same."""
    asked = _begun(bench)
    rules = bench.folder / "tree" / "policy" / "promotion.json"
    text = rules.read_text(encoding="utf-8")
    assert text.count(old) >= 1
    rules.write_text(text.replace(old, new, 1), encoding="utf-8")
    for method in ("promotion.evaluate", "promotion.ask_critic"):
        with pytest.raises(KernelError, match="other rules than this kernel") as refused:
            bench.desk.system.call(method, {**asked, "command_id": f"bent.{method}"})
        assert refused.value.code == "ERR_GATE_CLOSED"
    wish: Json = {"candidate_id": bench.candidate_id}
    assert bench.desk.system.call("promotion.decision", wish) is None
    rules.write_text(text, encoding="utf-8")
    said = bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "whole"})
    assert said["decision"]["decision"] == "defer"


def test_a_gate_that_could_not_do_its_work_says_why_and_decides_nothing(bench: Bench) -> None:
    """One that could not read its rules cannot name them. That is no gate with other rules, and to
    build it again would help nobody. And a fault that nobody expected, here a family whose name is
    half a sign, is told with its kind and its place."""
    asked = _begun(bench)
    rules, trial = bench.folder / "tree/policy/promotion.json", bench.trial_folder() / FILE
    odd = re.sub(r'"family":"[^"]*"', r'"family":"\\ud800"', trial.read_text("utf-8"), count=1)
    for number, (place, text, why) in enumerate((
        (rules, None, r"did not decide: the rules for a promotion cannot be read$"),
        (trial, odd, r"did not decide: [A-Z]\w+, trial\.py:\d+$"),
    )):  # fmt: skip
        whole = place.read_text(encoding="utf-8")
        assert text != whole
        place.unlink() if text is None else place.write_text(text, encoding="utf-8")
        for method in ("promotion.evaluate", "promotion.ask_critic"):
            with pytest.raises(KernelError, match=why) as refused:
                bench.desk.system.call(method, {**asked, "command_id": f"{number}.{method}"})
            assert refused.value.code == "ERR_GATE_CLOSED"
        wish: Json = {"candidate_id": bench.candidate_id}
        assert bench.desk.system.call("promotion.decision", wish) is None
        place.write_text(whole, encoding="utf-8")
    said = bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "whole"})
    assert said["decision"]["decision"] == "defer"


def test_a_gate_that_sends_a_change_to_a_person_is_heard_with_its_own_code(bench: Bench) -> None:
    """It could do its work and has named its rules. So whoever asked can tell "a person has to read
    this" from a gate that gave no answer."""
    asked = _begun(bench)
    before = bench.folder / "tree" / "defaults" / "policies" / "compaction.json"
    before.write_bytes(b"\xff")
    with pytest.raises(KernelError, match="a file is no text, so a person reads it") as refused:
        bench.desk.system.call("promotion.ask_critic", {**asked, "command_id": "ask"})
    assert refused.value.code == "ERR_CRITIC_NEEDS_OWNER"


def test_what_changes_while_the_gate_looks_is_seen_before_it_has_a_word(bench: Bench) -> None:
    """The gate needs a second or more for its answer. Another process begins one run of this trial
    after the other in that time, and the gate has not seen those."""
    asked = _begun(bench)
    header, *_ = run_so_far(bench.trial_folder() / "repair-0")
    run, *_ = arena_runs(header, [], {}, None)
    has_answered = threading.Event()
    begun: list[str] = []

    def begins() -> None:
        with KernelClient.connect(bench.desk.home, "system") as other:
            while not has_answered.wait(0.02):
                name = f"arena-{len(begun)}"
                other.call("arena.record_run", {**run, "command_id": name, "arena_run_id": name})
                begun.append(name)

    working = threading.Thread(target=begins)
    working.start()
    try:
        with pytest.raises(KernelError) as refused:
            bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "meanwhile"})
    finally:
        has_answered.set()
        working.join()
    assert (refused.value.code, bool(begun)) == ("ERR_STALE_BASE", True)
    wish: Json = {"candidate_id": bench.candidate_id}
    assert bench.desk.system.call("promotion.decision", wish) is None
    # Now nobody changes anything any more.
    said = bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "afterwards"})
    assert said["decision"]["decision"] == "defer"


def test_a_critic_that_was_two_models_is_not_the_one_that_was_measured(bench: Bench) -> None:
    """Its model was another one in the middle of its run. Only the first of the two was measured,
    and nobody knows which of them has written the answer."""
    asked = _begun(bench)
    measured(bench.desk, CRITIC, "critic", (12, 12, 12))
    goal = bench.desk.system.call("promotion.ask_critic", {**asked, "command_id": "ask"})["goal"]
    _looks(bench, "critic-two", goal, ["rev-1", "rev-2"])
    first = bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "two"})
    check = _check(first, "critic")
    assert (check["code"], check["value"]) == ("DEFER_OWNER_REVIEW", 0)
    # The same run with one model all the time comes from a critic that is able enough. It has said
    # nothing, so that is still no yes.
    _looks(bench, "critic-one", goal, ["rev-1", "rev-1"])
    second = bench.desk.system.call("promotion.evaluate", {**asked, "command_id": "one"})
    assert _check(second, "critic")["code"] == "DEFER_CRITIC_UNCLEAR"


def _looks(bench: Bench, run_id: str, goal: str, versions: list[str]) -> None:
    """A run of a critic, as the runtime writes it down. stands in: the model behind it, whose
    provider gives another version of it in the middle."""
    system, named = bench.desk.system, f"{CRITIC.provider_id}/{CRITIC.model_id}"
    session: Json = {"session_id": f"sess-{run_id}", "surface": "eval", "mode": "ask"}
    about: Json = {"model_profile": named, "project_id": TEMPLATE["project"]["project_id"]}
    system.call("ledger.session_create", {**session, **about})
    contract = {**TEMPLATE, "run_id": run_id, "session_id": session["session_id"], "goal": goal}
    token = system.call("run.submit", {"contract": {**contract, "mode": "ask"}})["run_token"]
    socket: Path = bench.desk.home / "run" / "kernel.sock"
    with KernelClient.connect_with(socket, Token(token)) as worker:

        def event(payload: Json, state: str | None = None) -> None:
            more: Json = {} if state is None else {"next_state": state}
            worker.call(
                "run.append_event",
                {"run_id": run_id, "event_type": "status", "payload": payload, **more},
            )

        event({"phase": "begin"}, "queued")
        event({"phase": "begin"}, "running")
        for version in versions:
            exact = {"model_version": version, "model_quantization": CRITIC.quantization}
            event({"phase": "setup", "model": named, **exact})
        event({"phase": "checks"}, "verifying")
        worker.call("run.finish", {"run_id": run_id, "receipt": receipt_of(run_id, Task())})
