"""The 30-day account of a plugin, read from a real kernel (plan §10.7, H3, Appendix A)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from harness_evolve.homeostasis.account import Account, read
from harness_evolve.homeostasis.rules import decide
from tests.harness_evolve.homeostasis.kernel_support import a_kernel_on_a_clock, install, ran
from tests.harness_memory.memory_support import Lab

ORGAN = "tokenizer-greek"


def _account(lab: Lab, organ: str = ORGAN, price: float | None = None) -> Account:
    found = read(lab.system, lab.home, datetime.now(UTC), price_per_mtok=price)
    return next(account for account in found.accounts if account.organ_id == organ)


def test_the_account_has_the_thirty_days_of_each_number() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "tokenizer_template", ORGAN)
        for _ in range(3):
            ran(lab, organs={"used": {ORGAN: 80}, "offered": [ORGAN]}, wall_ms=100)
        ran(lab, organs={"used": {ORGAN: 80}}, kind="task_fail", wall_ms=300)
        ran(lab, organs={"offered": [ORGAN]})
        ran(lab, organs={"offered": [ORGAN]})
        account = _account(lab)
        assert account.uses == 4
        assert account.errors == 1
        # The runs that used it, and the two that only offered it: six runs of the window.
        assert account.offered == 6
        assert account.observed == 6
        assert account.complete is True
        assert account.avg_prompt_tokens == 80
        assert account.avg_wall_ms == 150
        assert account.last_used is not None
        assert account.prompt_cost_tokens == 273
        assert account.ring in ("ring_2b", "ring_1")
        assert account.executable is True
        assert account.live is True
        assert account.state == "active"


def test_a_trial_or_a_test_is_no_use() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "tokenizer_template", ORGAN)
        ran(lab, organs={"used": {ORGAN: 80}}, origin="evolve_trial")
        ran(lab, organs={"used": {ORGAN: 80}}, origin="growth_trial")
        ran(lab, organs={"offered": [ORGAN]}, origin="evolve_trial")
        account = _account(lab)
        assert account.uses == 0
        assert account.offered == 0
        assert account.observed == 0


def test_the_window_is_the_thirty_days_before_the_clock() -> None:
    with a_kernel_on_a_clock() as (lab, clock):
        install(lab, "tokenizer_template", ORGAN)
        clock.move_to(datetime.now(UTC) - timedelta(days=40))
        ran(lab, organs={"used": {ORGAN: 80}})
        clock.move_to(datetime.now(UTC))
        account = _account(lab)
        assert account.uses == 0
        assert account.observed == 0


def test_prompt_tokens_are_paid_when_it_is_not_used() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "tokenizer_template", ORGAN)
        for _ in range(10):
            ran(lab, organs={"offered": [ORGAN]})
        account = _account(lab)
        assert account.uses == 0
        assert account.offered == 10
        made = decide(account, datetime.now(UTC), automatic=False, running=False)
        # Ten runs paid the 273 tokens of the prompt, although nobody used the plugin.
        assert made.numbers["prompt_tokens_30d"] == 2730


def test_money_is_null_without_prices_and_never_added_to_tokens() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "tokenizer_template", ORGAN)
        for _ in range(10):
            ran(lab, organs={"offered": [ORGAN]})
        assert _account(lab).money_usd_30d is None
        priced = _account(lab, price=2.0)
        assert priced.money_usd_30d == 2730 * 2.0 / 1_000_000
        assert priced.prompt_cost_tokens == 273


def test_a_plugin_without_an_account_is_recorded_new() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "tokenizer_template", ORGAN)
        now = datetime.now(UTC)
        account = _account(lab)
        assert account.state == "active"
        assert abs((account.state_since - now).total_seconds()) < 60


def test_a_skill_is_left_to_the_curator() -> None:
    with a_kernel_on_a_clock() as (lab, _clock):
        install(lab, "skill_hook_template", "skill-greek")
        found = read(lab.system, lab.home, datetime.now(UTC))
        assert all(account.organ_id != "skill-greek" for account in found.accounts)
