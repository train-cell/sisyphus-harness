"""What the words of a plugin have cost in the prompts of 30 days (plan §10.5, §10.7): each task at
the price of the model that did it, out of the file with the prices of the person. The kernel, its
record and the observer are the real ones."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from harness_evolve.homeostasis.account import WINDOW, Account, read
from harness_evolve.homeostasis.money import Money
from tests.harness_evolve.homeostasis.kernel_support import (
    TEMPLATES,
    Clock,
    a_kernel_on_a_clock,
    install,
    priced,
    ran,
)
from tests.harness_evolve.observe.evolve_support import OBSERVE, Task, Work, used
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"
COST = json.loads((TEMPLATES / "tokenizer_template/organ.json").read_text())["prompt_cost_tokens"]
MILLION = 1_000_000


@pytest.fixture
def desk() -> Iterator[tuple[Lab, Clock]]:
    with a_kernel_on_a_clock() as (lab, clock):
        install(lab, "tokenizer_template", ORGAN)
        yield lab, clock


def account_of(lab: Lab) -> Account:
    now = datetime.now(UTC)
    money = Money(lab.system, lab.home, now - WINDOW)
    accounts = read(lab.system, lab.home, now, money=money).accounts
    return next(one for one in accounts if one.organ_id == ORGAN)


def dollars_of(lab: Lab) -> float | None:
    return account_of(lab).money_usd_30d


def works(lab: Lab) -> Work:
    work = Work(lab)
    work.switch(OBSERVE)
    return work


def test_each_task_has_the_price_of_the_model_that_did_it(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    priced(lab.home, small=2, large=30)
    work = works(lab)
    work.run("Μέτρησε τις λέξεις", Task(used=used({ORGAN: 40})))
    work.run("Count the words", Task(used=used({ORGAN: 60}), model="large"))
    work.look()
    assert dollars_of(lab) == pytest.approx((40 * 2 + 60 * 30) / MILLION)


def test_a_task_that_only_had_it_at_hand_pays_what_the_others_have_measured(
    desk: tuple[Lab, Clock],
) -> None:
    """The money is about the same tokens as `prompt_tokens_30d`."""
    lab, _ = desk
    priced(lab.home, small=2)
    ran(lab, ORGAN)
    assert dollars_of(lab) == pytest.approx(COST * 2 / MILLION)
    ran(lab, used={ORGAN: 80})
    assert dollars_of(lab) == pytest.approx(2 * 80 * 2 / MILLION)


def test_a_task_that_another_model_took_over_pays_each_part_at_its_own_price(
    desk: tuple[Lab, Clock],
) -> None:
    lab, _ = desk
    priced(lab.home, small=2, large=30, helper=7)
    work = works(lab)
    first = work.begin("Διόρθωσε το λάθος")
    talk = lab.system.call("run.get", {"run_id": first})["contract"]["session_id"]
    helper = work.begin("Κοίτα τις δοκιμές", talk=talk, above=first)
    work.does(helper, Task(used=used({ORGAN: 10}), model="helper"))
    failed = Task(state="failed", reason="repeated_failure", used=used({ORGAN: 40}))
    work.does(first, failed)
    second = work.begin("Διόρθωσε το λάθος", talk=talk, above=first)
    work.does(second, Task(used=used({ORGAN: 60}), model="large"))
    work.look()
    account = account_of(lab)
    assert (account.offered, account.avg_prompt_tokens) == (1, 110)
    assert account.money_usd_30d == pytest.approx((10 * 7 + 40 * 2 + 60 * 30) / MILLION)


def test_a_run_that_went_on_with_another_model_pays_both(desk: tuple[Lab, Clock]) -> None:
    lab, _ = desk
    priced(lab.home, small=2, large=30)
    work = works(lab)
    run_id = work.begin("Γράψε την αναφορά")
    decided: dict[str, Any] = {
        "run_id": run_id, "step": 1, "task_class": "bug_fix", "language": "el",
        "project_type": "python", "policy": "3b" * 32, "preference": "balanced", "refused": [],
        "eligible": [{"route_id": "large", "provider_id": "local", "model_id": "large",
                      "model_revision": "1", "local": True}],
        "selected": "large", "reason": "το διάλεξε ο άνθρωπος",
    }  # fmt: skip
    lab.system.call("route.record", decided)
    work.does(run_id, Task(used=used({ORGAN: 40})))
    work.look()
    assert dollars_of(lab) == pytest.approx((40 * 2 + 40 * 30) / MILLION)


@pytest.mark.parametrize(
    "file", [None, "{", "[]", '{"providers": 7}', '{"providers": [{"id": "local"}]}']
)
def test_without_prices_that_read_it_is_unknown(desk: tuple[Lab, Clock], file: str | None) -> None:
    lab, _ = desk
    if file is not None:
        (lab.home / "config").mkdir(exist_ok=True)
        (lab.home / "config" / "models.json").write_text(file)
    ran(lab, used={ORGAN: 80})
    assert dollars_of(lab) is None


def test_one_price_that_nobody_knows_makes_the_sum_unknown_and_not_smaller(
    desk: tuple[Lab, Clock],
) -> None:
    lab, _ = desk
    priced(lab.home, small=2, large=None)
    work = works(lab)
    work.run("Μέτρησε τις λέξεις", Task(used=used({ORGAN: 40})))
    work.look()
    assert dollars_of(lab) == pytest.approx(40 * 2 / MILLION)
    work.run("Count the words", Task(used=used({}, ORGAN), model="large"))
    work.look()
    assert dollars_of(lab) is None


@pytest.mark.parametrize("wrong", [-1, True, "2", 1e999])
def test_a_price_that_is_none_is_no_price(desk: tuple[Lab, Clock], wrong: Any) -> None:
    lab, _ = desk
    priced(lab.home, small=wrong)
    ran(lab, used={ORGAN: 80})
    assert dollars_of(lab) is None


def test_what_nobody_had_at_hand_has_cost_nothing_and_before_any_word_it_is_unknown(
    desk: tuple[Lab, Clock],
) -> None:
    lab, _ = desk
    priced(lab.home, small=2)
    assert dollars_of(lab) is None
    ran(lab, "tokenizer-other")
    assert dollars_of(lab) == 0


def test_a_trial_and_what_is_older_than_the_window_cost_the_plugin_nothing(
    desk: tuple[Lab, Clock],
) -> None:
    lab, clock = desk
    priced(lab.home, small=2)
    now = datetime.now(UTC)
    clock.move_to(now - timedelta(days=31))
    ran(lab, used={ORGAN: 80})
    clock.move_to(now)
    ran(lab, used={ORGAN: 80}, origin="evolve_trial")
    ran(lab, used={ORGAN: 80}, kind="task_fail")
    assert dollars_of(lab) == pytest.approx(80 * 2 / MILLION)


def test_more_tasks_than_one_answer_has_are_no_sum(
    desk: tuple[Lab, Clock], monkeypatch: pytest.MonkeyPatch
) -> None:
    lab, _ = desk
    priced(lab.home, small=2)
    # A shorter answer, and no function of ours: two thousand tasks would take minutes.
    monkeypatch.setattr("harness_evolve.observe.observer.MOST_EVENTS", 1)
    ran(lab, used={ORGAN: 80})
    assert dollars_of(lab) == pytest.approx(80 * 2 / MILLION)
    ran(lab, used={ORGAN: 80})
    assert dollars_of(lab) is None
