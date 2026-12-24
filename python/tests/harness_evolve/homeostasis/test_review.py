"""What the review does, with the real kernel (plan §10.7, H3, §10.6, §0)."""

from __future__ import annotations

import json
from collections.abc import Iterator

import pytest
from harness_evolve.errors import EvolveFailure
from harness_evolve.homeostasis import HOMEOSTASIS, Homeostasis
from harness_evolve.homeostasis.account import read
from tests.harness_evolve.homeostasis.kernel_support import (
    Json,
    TimeLine,
    a_kernel_on_a_clock,
    install,
    install_files,
    ran,
)
from tests.harness_evolve.observe.evolve_support import Work
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"
DECLARED = "memory-policy"
PURPOSE = "Κανόνες για τους τόνους των ελληνικών λέξεων."
OTHER_PURPOSE = "Ένα εντελώς άλλο θέμα: το ημερολόγιο των συναντήσεων της ομάδας."


@pytest.fixture
def desk() -> Iterator[tuple[Lab, TimeLine]]:
    with a_kernel_on_a_clock() as (lab, clock):
        Work(lab).switch(HOMEOSTASIS, True)
        yield lab, TimeLine(clock)


def _review(lab: Lab, time: TimeLine) -> Homeostasis:
    return Homeostasis(lab.system, lab.home, time, owner=lab.owner)


def _record(lab: Lab, organ: str) -> dict[str, object]:
    rows: list[dict[str, object]] = lab.system.call("ledger.organ_accounts", {"limit": 200})[
        "items"
    ]
    found: dict[str, object] = next(row for row in rows if row["organ_id"] == organ)
    return found


def _declared_files(purpose: str) -> dict[str, bytes]:
    """A plugin of text only: its ring is 2A, and it runs nothing."""
    organ = {"organ_id": DECLARED, "purpose": purpose, "prompt_cost_tokens": 90}
    return {
        "organ.json": json.dumps(organ, ensure_ascii=False).encode("utf-8"),
        "policy.json": b'{"keep": 1}\n',
    }


def test_while_the_switch_is_off_a_review_changes_nothing(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    Work(lab).switch(HOMEOSTASIS, False)
    install(lab, "tokenizer_template", ORGAN)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    look = _review(lab, time).review()
    assert look.switched_on is False
    assert look.steps == [] and look.proposals == []
    assert lab.system.call("ledger.organ_accounts", {"limit": 200})["items"] == []
    shown = _review(lab, time).accounts()
    assert [row["applied"] for row in shown.accounts] == [False]


def test_a_new_plugin_is_recorded_and_rests(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    done = _review(lab, time).review()
    assert done.steps == []
    record = _record(lab, ORGAN)
    assert record["state"] == "active"
    shown = done.accounts[0]
    assert shown["action"] == "keep" and "rest" in shown["reason"]


def test_a_deferred_plugin_comes_back_at_its_next_use(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    time.days(-60)
    _review(lab, time).review()
    time.days(60)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    deferred = _review(lab, time).review()
    assert [step.after for step in deferred.steps] == ["lazy"]
    assert _record(lab, ORGAN)["state"] == "lazy"
    ran(lab, organs={"used": {ORGAN: 90}})
    back = _review(lab, time).review()
    assert [step.after for step in back.steps] == ["active"]
    assert _record(lab, ORGAN)["state"] == "active"


def test_a_pinned_plugin_is_never_put_away(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    time.days(-60)
    _review(lab, time).review()
    lab.owner.call("ledger.pin_organ", {"organ_id": ORGAN, "pinned": True})
    time.days(60)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    done = _review(lab, time).review()
    assert done.steps == []
    time.days(31)
    later = _review(lab, time).review()
    assert later.steps == [] and later.proposals == []
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []
    assert _record(lab, ORGAN)["state"] == "active"


def test_a_running_session_keeps_its_plugin(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    time.days(-60)
    _review(lab, time).review()
    time.days(60)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    lab.session(surface="tui", says="")
    done = _review(lab, time).review()
    assert done.steps == []
    assert done.accounts[0]["action"] == "keep"
    assert "running" in done.accounts[0]["reason"]


def test_with_the_kill_switch_on_nothing_is_archived(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    _review(lab, time).review()
    # A fresh home has no kill switch file, so evolution is stopped: nothing may be archived.
    with pytest.raises(EvolveFailure) as refused:
        _review(lab, time).approve_archive(ORGAN)
    assert refused.value.args[0].startswith("ERR_KILL_SWITCH")
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_an_executable_plugin_becomes_a_proposal_and_is_not_archived(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    time.days(-60)
    _review(lab, time).review()
    time.days(60)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    _review(lab, time).review()
    time.days(31)
    for _ in range(10):
        ran(lab, organs={"offered": [ORGAN]})
    done = _review(lab, time).review()
    assert [(p.organ_id, p.kind) for p in done.proposals] == [(ORGAN, "archive")]
    assert "person" in done.proposals[0].reason
    assert done.steps == []
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_without_the_automatic_gate_a_declarative_plugin_is_a_proposal(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    install_files(lab, DECLARED, "context_policy", _declared_files(PURPOSE))
    time.days(-60)
    first = _review(lab, time).review()
    assert first.automatic is False
    time.days(60)
    for _ in range(10):
        ran(lab, organs={"offered": [DECLARED]})
    _review(lab, time).review()
    time.days(31)
    for _ in range(10):
        ran(lab, organs={"offered": [DECLARED]})
    done = _review(lab, time).review()
    assert [(p.organ_id, p.kind) for p in done.proposals] == [(DECLARED, "archive")]
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_a_merge_is_only_a_proposal(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install_files(lab, "memory-one", "context_policy", _declared_files(PURPOSE))
    install_files(lab, "memory-two", "context_policy", _declared_files(PURPOSE))
    done = _review(lab, time).review()
    merges = [p for p in done.proposals if p.kind == "merge"]
    assert len(merges) == 1
    assert {merges[0].organ_id, *merges[0].with_} == {"memory-one", "memory-two"}
    assert done.steps == []
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_a_script_named_as_text_is_still_executable(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    # A script with the executable bit, under a name that says it is text.
    files = _declared_files(PURPOSE) | {"notes.txt": b"console.log('hi')\n"}
    install_files(lab, DECLARED, "context_policy", files, frozenset({"notes.txt"}))
    manifest = lab.system.call(
        "store.get_manifest",
        {"artifact_id": DECLARED, "sha256": _current(lab, DECLARED)},
    )
    assert manifest["ring"] != "ring_2a"
    account = next(a for a in read(lab.system, lab.home, time.now()).accounts)
    assert account.executable is True


def test_the_curator_and_homeostasis_never_both_act_on_one_plugin(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    install(lab, "skill_hook_template", "skill-greek")
    _review(lab, time).review()
    tokenizer_before = _record(lab, ORGAN)
    # The curator keeps the skills. Its review looks at the skill, and leaves the tokenizer alone.
    from harness_memory.curator.curator import Curator
    from harness_memory.curator.shelf import Sources

    empty = lab.home / "defaults" / "skills"
    empty.mkdir(parents=True, exist_ok=True)
    sources = Sources(lab.home, empty, lab.system)
    Curator(sources, lab.system, lab.owner).review(time.now())
    assert _record(lab, ORGAN) == tokenizer_before
    skills = [row for row in _records(lab) if row["organ_id"] == "skill-greek"]
    assert all(row["organ_kind"] == "skill_hook" for row in skills)
    # Homeostasis never records a skill of its own: its accounts leave the skill out.
    assert all(a.kind != "skill_hook" for a in read(lab.system, lab.home, time.now()).accounts)


def _records(lab: Lab) -> list[dict[str, object]]:
    return list(lab.system.call("ledger.organ_accounts", {"limit": 200})["items"])


def _current(lab: Lab, organ: str) -> str:
    rows = lab.system.call("store.list_artifacts", {"limit": 200})["items"]
    return str(next(row["current_sha256"] for row in rows if row["artifact_id"] == organ))


def test_the_owners_protected_list_keeps_a_plugin(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install_files(lab, DECLARED, "context_policy", _declared_files(PURPOSE))
    install_files(lab, "memory-other", "context_policy", _declared_files(OTHER_PURPOSE))
    _review(lab, time).review()
    (lab.home / "config").mkdir(mode=0o700, exist_ok=True)
    (lab.home / "config" / "homeostasis.json").write_text(json.dumps({"protected": [DECLARED]}))
    time.days(35)
    for organ in (DECLARED, "memory-other"):
        for _ in range(10):
            ran(lab, organs={"offered": [organ]})
    done = _review(lab, time).review()
    assert [step.organ_id for step in done.steps] == ["memory-other"]
    kept = next(row for row in done.accounts if row["organ_id"] == DECLARED)
    assert kept["action"] == "keep" and "the owner keeps it" in str(kept["reason"])


def test_a_damaged_protected_list_decides_nothing(desk: tuple[Lab, TimeLine]) -> None:
    lab, time = desk
    install_files(lab, DECLARED, "context_policy", _declared_files(PURPOSE))
    (lab.home / "config").mkdir(mode=0o700, exist_ok=True)
    (lab.home / "config" / "homeostasis.json").write_text("{not json")
    done = _review(lab, time).review()
    assert done.accounts == [] and done.steps == [] and done.proposals == []
    assert any("cannot be read" in problem for problem in done.problems)


def test_a_clock_that_jumps_forward_archives_nothing_in_one_go(
    desk: tuple[Lab, TimeLine],
) -> None:
    lab, time = desk
    install_files(lab, DECLARED, "context_policy", _declared_files(PURPOSE))
    _review(lab, time).review()
    time.days(400)
    for _ in range(10):
        ran(lab, organs={"offered": [DECLARED]})
    first = _review(lab, time).review()
    assert [(step.before, step.after) for step in first.steps] == [("active", "lazy")]
    assert first.proposals == []
    again = _review(lab, time).review()
    assert again.steps == [] and again.proposals == []
    assert lab.system.call("store.list_organs", {"limit": 200})["items"] == []


def test_a_review_writes_no_run_of_its_own(desk: tuple[Lab, TimeLine]) -> None:
    """The observer reads runs only. A review writes none, so it cannot count as use of a plugin."""
    lab, time = desk
    install(lab, "tokenizer_template", ORGAN)
    since: Json = {"since_utc": "2000-01-01T00:00:00.000Z", "limit": 1000}
    before = lab.system.call("ledger.query_telemetry", since)
    _review(lab, time).review()
    after = lab.system.call("ledger.query_telemetry", since)
    assert len(after) == len(before)
