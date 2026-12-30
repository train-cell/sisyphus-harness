"""The 30-day account of a plugin, read from a real kernel (plan §10.7, H3, Appendix A)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from harness_evolve.clock import utc_text
from harness_evolve.homeostasis.account import (
    JUST_BEGUN,
    WINDOW,
    Account,
    Problem,
    Reading,
    read,
)
from harness_evolve.homeostasis.money import Money
from harness_evolve.homeostasis.rules import decide
from tests.harness_evolve.homeostasis.kernel_support import (
    SKILL,
    TEMPLATES,
    Clock,
    a_kernel_on_a_clock,
    a_run_at_work,
    install,
    install_files,
    priced,
    ran,
)
from tests.harness_evolve.observe.evolve_support import OBSERVE, Task, Work, used
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"
# What the plugin says in its manifest that its words cost in a prompt.
COST = json.loads((TEMPLATES / "tokenizer_template/organ.json").read_text())["prompt_cost_tokens"]
OTHER = "tokenizer-other"


@pytest.fixture
def desk() -> Iterator[tuple[Lab, Clock]]:
    with a_kernel_on_a_clock() as (lab, clock):
        install(lab, "tokenizer_template", ORGAN)
        yield lab, clock


def _read(lab: Lab, now: datetime | None = None) -> Reading:
    return read(lab.system, lab.home, now or datetime.now(UTC))


def _account(lab: Lab, organ: str = ORGAN) -> Account:
    accounts = _read(lab).accounts
    return next(account for account in accounts if account.organ_id == organ)


def test_the_account_has_the_thirty_days_of_each_number(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    for _ in range(3):
        ran(lab, used={ORGAN: 80}, wall_ms=100)
    ran(lab, used={ORGAN: 80}, kind="task_fail", wall_ms=300)
    ran(lab, ORGAN)
    ran(lab, ORGAN, wrong=[ORGAN], missed=["tokenizer-gone"], kind="user_correction")
    account = _account(lab)
    # The runs that used it and those that only had it at hand. A correction is no run.
    assert (account.uses, account.offered, account.errors, account.wrong) == (4, 5, 1, 1)
    assert (account.avg_prompt_tokens, account.avg_wall_ms) == (80, 150)
    assert account.last_used is not None
    # As the plugin declares it in its manifest.
    assert account.prompt_cost_tokens == COST > 0
    assert (account.kind, account.ring, account.executable) == ("tokenizer", "ring_2b", True)
    assert (account.state, account.reported, account.at_work) == ("active", True, False)


def test_real_runs_and_the_real_observer_fill_the_account(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    work = Work(lab)
    work.switch(OBSERVE)
    said = used({ORGAN: 40})
    idle = used({}, ORGAN)
    work.run("Μέτρησε τις λέξεις", Task(used=said))
    work.run("Count the words", Task(used=said, language="en"))
    work.run("Καλημέρα", Task(used=idle))
    # Neither a trial nor a run that says nothing is a use, or a chance to be used.
    work.run("Δοκίμασε", Task(used=said), origin="evolve_trial")
    work.run("Τι ώρα είναι;", Task())
    assert not _account(lab).reported
    work.look()
    account = _account(lab)
    assert (account.uses, account.offered, account.avg_prompt_tokens) == (2, 3, 40)
    assert (account.reported, account.at_work) == (True, False)


@pytest.mark.parametrize("origin", ["evolve_trial", "growth_trial", "test", "replay"])
def test_a_trial_or_a_test_is_no_use(desk: tuple[Lab, Clock], origin: str) -> None:
    lab, _ = desk
    ran(lab, ORGAN, used={ORGAN: 80}, origin=origin)
    account = _account(lab)
    assert (account.uses, account.offered, account.reported) == (0, 0, False)


def test_the_window_is_the_thirty_days_before_the_clock(desk: tuple[Lab, Clock]) -> None:
    lab, clock = desk
    now = datetime.now(UTC)
    clock.move_to(now - timedelta(days=30, minutes=5))
    ran(lab, used={ORGAN: 80})
    clock.move_to(now - timedelta(days=29))
    ran(lab, ORGAN)
    clock.move_to(now)
    account = _account(lab)
    assert (account.uses, account.offered) == (0, 1)
    # That it was used before is known all the same.
    assert account.last_used is not None
    assert (now - account.last_used).days == 30


def test_a_job_of_the_calendar_keeps_what_it_used_for_a_year(desk: tuple[Lab, Clock]) -> None:
    lab, clock = desk
    now = datetime.now(UTC)
    clock.move_to(now - timedelta(days=399))
    ran(lab, used={ORGAN: 80}, origin="cron_run")
    clock.move_to(now)
    assert _account(lab).used_by_job_within_400d


def test_prompt_tokens_are_paid_when_it_is_not_used(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    for _ in range(10):
        ran(lab, ORGAN)
    account = _account(lab)
    assert (account.uses, account.offered) == (0, 10)
    # Ten runs paid the tokens of the prompt, although nobody used the plugin.
    numbers = decide(account, datetime.now(UTC), automatic=False).numbers
    assert (numbers["prompt_tokens_30d"], numbers["prompt_tokens_per_use"]) == (10 * COST, None)
    assert account.money_usd_30d is None
    priced(lab.home, small=2.0)
    now = datetime.now(UTC)
    money = Money(lab.system, lab.home, now - WINDOW)
    [account] = read(lab.system, lab.home, now, money=money).accounts
    assert account.money_usd_30d == 10 * COST * 2.0 / 1_000_000


def test_only_the_parts_of_runs_that_go_on_are_at_work(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    install(lab, "tokenizer_template", OTHER)

    def busy(now: datetime | None = None) -> list[str]:
        return [one.organ_id for one in _read(lab, now).accounts if one.at_work]

    # A conversation of last month, whose runs have all ended, holds nothing.
    talk = lab.session(says="")
    Work(lab).run("Κάτι παλιό", Task(), talk=talk)
    assert busy() == []
    with a_run_at_work(lab, ORGAN, "rule.follow-up"):
        assert busy() == [ORGAN]
    assert busy() == []
    # One that has just begun has not said yet what it works with. After an hour nobody waits for
    # its word any more: it takes what is live when it begins.
    lab.begins()
    assert busy() == [ORGAN, OTHER]
    assert busy(datetime.now(UTC) + JUST_BEGUN + timedelta(minutes=1)) == []


@pytest.mark.parametrize("says", ["όλα", [7], [{"id": 7}], {"id": ORGAN}])
def test_a_run_that_cannot_be_read_may_work_with_everything(
    desk: tuple[Lab, Clock], says: object
) -> None:
    lab, _ = desk
    with a_run_at_work(lab, says=says) as run:
        found = _read(lab)
        assert [one.at_work for one in found.accounts] == [True]
        assert found.problems == [Problem("unreadable_run", run)]
        # Two that read say nothing against the third.
        with a_run_at_work(lab, OTHER), a_run_at_work(lab):
            assert _read(lab).accounts[0].at_work
    assert (_read(lab).accounts[0].at_work, _read(lab).problems) == (False, [])


def test_a_record_of_a_run_that_is_damaged_holds_up_no_other_number(
    desk: tuple[Lab, Clock],
) -> None:
    lab, _ = desk
    ran(lab, ORGAN)
    with a_run_at_work(lab, ORGAN) as run:
        with sqlite3.connect(lab.home / "state" / "ledger.sqlite", timeout=5) as ledger:
            ledger.execute(
                "UPDATE stream_events SET payload_json = '{' WHERE run_id = ? AND run_seq = 1",
                (run,),
            )
        found = _read(lab)
        assert (found.accounts[0].offered, found.accounts[0].at_work) == (1, True)
        assert found.problems == [Problem("unreadable_run", run)]


def test_more_open_runs_than_one_list_has_may_work_with_everything(
    desk: tuple[Lab, Clock], monkeypatch: pytest.MonkeyPatch
) -> None:
    lab, _ = desk
    # A shorter list, and no function of ours: five hundred open runs would take minutes.
    monkeypatch.setattr("harness_evolve.homeostasis.account.OPEN_RUNS", 2)
    with a_run_at_work(lab), a_run_at_work(lab):
        found = _read(lab)
        assert (found.accounts[0].at_work, found.problems) == (True, [Problem("many_runs", "2")])
    assert not _read(lab).accounts[0].at_work


def test_a_new_version_has_its_thirty_days_again(desk: tuple[Lab, Clock]) -> None:
    """How long the version before was not used says nothing about it."""
    lab, _ = desk
    now = datetime.now(UTC)
    report: dict[str, Any] = {
        "organ_id": ORGAN, "organ_kind": "tokenizer", "provenance": "human", "state": "stale",
        "state_since_utc": utc_text(now - timedelta(days=40)), "invocations_30d": 0,
        "errors_30d": 0, "avg_prompt_tokens": 0, "avg_wall_ms": 0, "last_used_utc": None,
    }  # fmt: skip
    live = _account(lab).installed_sha256
    lab.system.call("ledger.record_organ", report | {"installed_sha256": live})
    same = _account(lab)
    assert (same.state, (now - same.state_since).days) == ("stale", 40)
    lab.system.call("ledger.record_organ", report | {"installed_sha256": "cd" * 32})
    newer = _account(lab)
    assert (newer.state, newer.state_since >= now) == ("active", True)


def test_a_plugin_whose_files_the_store_cannot_read_is_named(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    [manifest] = (lab.home / "store/artifacts" / ORGAN / "manifests").iterdir()
    manifest.chmod(0o600)
    manifest.write_text("{")
    account = _account(lab)
    assert (account.damaged, account.kind, account.ring) == (True, None, None)


def test_a_plugin_without_an_account_is_new(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    now = datetime.now(UTC)
    account = _account(lab)
    assert account.state == "active"
    assert abs((account.state_since - now).total_seconds()) < 60


def test_what_only_is_text_cannot_say_that_it_holds_a_secret(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    grants = [{"permission": "secret_use", "scope": {"kind": "secret", "names": ["mail"]}}]
    organ = {"purpose": "Κρατά τα μυστικά.", "prompt_cost_tokens": 9, "permissions": grants}
    files = {"organ.json": json.dumps(organ, ensure_ascii=False).encode(), "policy.json": b"{}"}
    install_files(lab, "memory-text", "context_policy", files)
    # The owner has said yes to one that runs, with its rights in front of their eyes.
    files["run.mjs"] = b"console.log(1)\n"
    install_files(lab, "memory-runs", "context_policy", files, frozenset({"run.mjs"}))
    assert not _account(lab, "memory-text").holds_secret_use
    assert _account(lab, "memory-runs").holds_secret_use


def test_a_damaged_manifest_of_the_plugin_says_nothing(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    [version] = (lab.home / "store/artifacts" / ORGAN / "versions").iterdir()
    organ = version / "organ.json"
    organ.chmod(0o600)
    organ.write_text(organ.read_text().replace(str(COST), "1"))
    account = _account(lab)
    assert (account.prompt_cost_tokens, account.purpose) == (None, "")


def test_who_is_looked_after_here(desk: tuple[Lab, Clock]) -> None:
    """A skill has its curator (§9.3). A hook has nobody else, and a learned rule is no plugin."""
    lab, _ = desk
    install_files(lab, "skill.greek", "skill", SKILL)
    install(lab, "skill_hook_template", "hook-greek")
    install_files(lab, "rule.commits", "prompt_module", {"RULE.md": "Κράτα το μικρό.\n".encode()})
    kinds = {account.organ_id: account.kind for account in _read(lab).accounts}
    assert kinds == {ORGAN: "tokenizer", "hook-greek": "skill_hook", "rule.commits": None}
