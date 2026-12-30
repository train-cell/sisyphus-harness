"""A job on offer has in it what the person has typed (plan §11.4, H11). The night asks only a
critic who may read that, and it says so before the first attempt when there is none: a trial takes
hours, and its critic comes at the end. The arm and its model are played (`played_arm.py`)."""

from __future__ import annotations

import pytest
from harness_evolve.economics.used import folder_for
from harness_evolve.grow.grow import Grown
from harness_evolve.grow.job import grow_job
from harness_evolve.observe.diagnose import CONTEXT_LOSS
from harness_evolve.observe.observer import Observer
from tests.harness_evolve.grow.grow_support import proposal_of
from tests.harness_evolve.grow.job_support import GOAL, LOCAL, ZONE, asked
from tests.harness_evolve.night.night_support import Nights, day_after, nights, stop
from tests.harness_evolve.night.test_night_brought import shop
from tests.harness_evolve.night.test_night_owner import at_once
from tests.harness_evolve.night.test_night_turn import shown_and_proposed, with_words
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.propose.propose_support import a_case

# With the kit for plugins and the switches for their tools: a job on offer is one.
__all__ = ["nights", "shop"]
# The most able one, on another computer, and a smaller one here.
FAR, HERE = "cloud/large", "local/other"
# The provider alone would be allowed, and the run had to stay here all the same.
KEPT: Json = {"local_only": True, "allowed_providers": ["cloud", "local"]}
OTHER: Json = {"local_only": False, "allowed_providers": ["another", "local"]}


def grown(shop: Nights, privacy: Json) -> Grown:
    """The job for what the person asks for each morning, in runs with this rule."""
    desk = shop.desk
    asked(desk, contract={"privacy": privacy})
    Observer(desk.system, desk.clock).look()
    outcome = grow_job(desk.system, desk.home, desk.clock, ZONE, "el")
    assert isinstance(outcome, Grown), outcome
    return outcome


def judge(shop: Nights, model: str, **more: object) -> Json:
    mark = shop.folder / f"asked-{model.replace('/', '-')}"
    told: Json = {"command": ["/usr/bin/touch", str(mark)], "model": model, "most_usd": None}
    return told | {"is_here": model == HERE} | more


def begins(shop: Nights, hand: Json) -> Json:
    """The step of a night that has begun with its proof and was stopped then."""
    night = shop.started("--hands", str(shop.hands(hand)))
    shop.waits_until(lambda: shop.attempts() >= 1, "the first attempt", night)
    assert stop(night)[0] == 130
    [step] = shop.record()["steps"]
    return dict(step)


@pytest.mark.parametrize(
    ("privacy", "says_where"),
    [(KEPT, True), (LOCAL, False), (OTHER, True)],
    ids=["kept here", "nobody says where the critic is", "for another provider only"],
)
def test_a_job_with_words_that_stay_here_waits_when_every_critic_is_away(
    shop: Nights, privacy: Json, says_where: bool
) -> None:
    grown(shop, privacy)
    critic = judge(shop, FAR)
    if not says_where:
        del critic["is_here"]
    for day in (0, 1):
        told = at_once(shop, shop.hand(critic=critic), day=day_after(day))
        assert (told["code"], told["steps"], shop.requests()) == ("words_stay", [], 0)
    for text in told["said"].values():
        assert FAR in text and "bench model" in text and "cron task" in text
        assert GOAL not in text


def test_the_critic_of_such_a_job_costs_what_the_one_costs_who_reads_it(shop: Nights) -> None:
    """The person has allowed no dollars, and nobody who wants some is asked."""
    name = grown(shop, LOCAL).candidate_id
    dear = judge(shop, FAR, most_usd=0.5)
    step = begins(shop, shop.hand(critic=dear, judges=[judge(shop, HERE)]))
    assert (step["about"], step["critic"], step["critic_is_another"]) == (name, HERE, True)


def test_words_that_this_provider_has_had_already_are_no_reason_to_wait(shop: Nights) -> None:
    grown(shop, {"local_only": False, "allowed_providers": ["cloud", "local"]})
    hand = shop.hand(critic=judge(shop, FAR), judges=[judge(shop, HERE)])
    assert begins(shop, hand)["critic"] == FAR


def test_a_change_without_words_of_the_person_keeps_the_most_able_critic(shop: Nights) -> None:
    shown_and_proposed(shop)
    hand = shop.hand(critic=judge(shop, FAR), judges=[judge(shop, HERE)])
    assert begins(shop, hand)["critic"] == FAR


def test_the_critic_here_is_not_asked_every_night_when_its_yes_was_not_enough(
    shop: Nights,
) -> None:
    job = grown(shop, LOCAL)
    hand = shop.hand(critic=judge(shop, FAR), judges=[judge(shop, HERE)])
    begins(shop, hand)
    still: Json = {"check": "critic", "state": "open", "code": "DEFER_OWNER_REVIEW"}
    made = proposal_of(shop.desk, job, a_case(CONTEXT_LOSS))
    with_words(shop.desk).decided(made, "defer", check=still)
    folder = folder_for(shop.desk.home, job.candidate_id)
    assert folder is not None
    (folder / "night-critic.json").write_text(f'"{HERE}"', encoding="utf-8")
    asked_before = shop.requests()
    told = at_once(shop, hand, day=day_after(1))
    assert (told["code"], told["steps"], shop.requests()) == ("waits", [], asked_before)
