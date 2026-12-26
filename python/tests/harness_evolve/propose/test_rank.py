"""What is worth a trial (plan §10.1 step 3, §10.5, H10, H11)."""

from __future__ import annotations

import dataclasses
from dataclasses import replace

import pytest
from harness_evolve.economics import Amount, Dollars, Minutes, Tokens
from harness_evolve.observe.cases import CHANGE, FAILURE, Case, Occasion
from harness_evolve.observe.diagnose import CONTEXT_LOSS, MODEL_LIMIT, WRONG_TOOL
from harness_evolve.propose.rank import (
    CORRECTNESS,
    DOLLARS,
    SAFETY,
    SAVING,
    TOKENS,
    Costs,
    Worth,
    lane_of,
    rank,
    saving_of,
    weigh,
    with_upkeep,
)
from harness_evolve.propose.words import weakness


def an_occasion(
    number: int, tokens: int | None = 3_000, cost: float | None = None, wall_ms: int | None = 60_000
) -> Occasion:
    return Occasion(
        task_id=f"task-{number}",
        run_id=f"run-{number}",
        seq=number,
        conversation=f"talk-{number}",
        request_of=f"run-{number}",
        ended_utc="2026-12-24T09:00:00.000Z",
        project_id="proj",
        code=None,
        tokens=tokens,
        cost_usd=cost,
        wall_ms=wall_ms,
    )


def a_case(cause: str = MODEL_LIMIT, times: int = 2, **occasion: object) -> Case:
    occasions = tuple(an_occasion(number, **occasion) for number in range(times))  # type: ignore[arg-type]
    return Case(
        case_id=f"case-{cause}-{times}",
        kind=FAILURE,
        cause=cause,
        at=None,
        model_id="small",
        project_type="python",
        language="el",
        next_step=CHANGE,
        occasions=occasions,
        independent=times,
        of_tasks=times,
        slowed=0,
    )


TRIAL = Costs(Amount.of(dollars=None, tokens=120_000, minutes=0.0))


@pytest.mark.parametrize(("times", "goes"), [(10, False), (39, False), (40, False), (41, True)])
def test_the_example_of_the_plan_breaks_even_at_forty_and_goes_after_that(
    times: int, goes: bool
) -> None:
    worth = weigh(a_case(times=times), TRIAL)
    assert (worth.lane, worth.measure, worth.goes) == (SAVING, TOKENS, goes)
    assert worth.missing == max(0, 41 - times)
    assert worth.net.tokens == Tokens(times * 3_000 - 120_000)


def test_what_waits_says_which_number_is_missing_in_both_languages() -> None:
    worth = weigh(a_case(times=10), TRIAL)
    assert "120,000 tokens" in worth.why()
    assert "31 more occasions than the 10" in worth.why()
    assert "31 περιπτώσεις παραπάνω από τις 10" in worth.why("el")
    unknown = weigh(a_case(times=10, tokens=None), TRIAL)
    assert (unknown.goes, unknown.missing) == (False, None)
    assert "nobody knows" in unknown.why()
    assert "δεν είναι γνωστό" in unknown.why("el")


def test_correctness_goes_without_payback_and_a_limit_of_the_model_does_not() -> None:
    wrong = weigh(a_case(CONTEXT_LOSS, times=2), TRIAL)
    assert (wrong.lane, wrong.pays, wrong.goes) == (CORRECTNESS, False, True)
    assert "does not have to pay" in wrong.why()
    assert "δεν χρειάζεται" in wrong.why("el")
    assert lane_of(a_case(MODEL_LIMIT)) == SAVING


def test_a_language_that_nobody_reads_is_a_matter_of_correctness() -> None:
    gap = replace(a_case(cause="capability_gap"), kind="gap", next_step="grow", language=None)
    assert weigh(replace(gap, at="tool:send_fax"), TRIAL).lane == SAVING
    unread = replace(gap, at="language:go")
    assert weigh(unread, TRIAL).goes
    english, greek = weakness(unread), weakness(replace(unread, language="el"))
    assert "the code index reads no file of the language of these projects (go)" in english
    assert "το ευρετήριο κώδικα δεν διαβάζει τη γλώσσα αυτών των έργων (go)" in greek


def test_money_decides_when_some_is_spent_and_tokens_when_the_price_is_unknown() -> None:
    trial = Costs(Amount.of(dollars=2.0, tokens=120_000, minutes=0.0))
    dear = weigh(a_case(times=5, cost=0.5), trial)
    # 2.50 dollars against 2.00, although the tokens alone would not pay.
    assert (dear.measure, dear.goes, dear.net.dollars) == (DOLLARS, True, Dollars(0.5))
    assert dear.net.tokens == Tokens(-105_000)
    assert "0.50 dollars" in dear.why()
    even = weigh(a_case(times=4, cost=0.5), trial)
    assert (even.goes, even.missing) == (False, 1)
    free = weigh(a_case(times=41, cost=0.0), Costs(Amount.of(dollars=0.0, tokens=120_000)))
    assert (free.measure, free.goes) == (TOKENS, True)
    unpriced = weigh(a_case(times=41), Costs(Amount.of(dollars=2.0, tokens=120_000)))
    assert (unpriced.measure, unpriced.goes) == (TOKENS, True)


def test_the_three_measures_are_never_added_and_unknown_is_never_zero() -> None:
    some = Amount.of(1.0, 10, None).plus(Amount.of(None, 5, 2.0))
    assert some == Amount.of(None, 15, None)
    assert Amount.of(1.0, 10, 3.0).less(Amount.of(0.5, 4, 1.0)) == Amount.of(0.5, 6, 2.0)
    whole = Costs(Amount.of(1.0, 10, 1.0), Amount.of(0.0, 0, 5.0), Amount.of(None, 3, 0.0))
    assert whole.all == Amount.of(None, 13, 6.0)


def test_the_saving_is_a_careful_one() -> None:
    case = a_case(times=8)
    sizes = [900, 1_000, 1_100, 1_200, 5_000, 6_000, 7_000, 900_000]
    occasions = tuple(
        dataclasses.replace(one, tokens=size)
        for one, size in zip(case.occasions, sizes, strict=True)
    )
    case = dataclasses.replace(case, occasions=occasions)
    assert saving_of(case).tokens == Tokens(1_000)
    assert saving_of(case).minutes == Minutes(1.0)
    # One without a number is left out and is not taken for zero.
    some = dataclasses.replace(case, occasions=(an_occasion(1, tokens=None), an_occasion(2)))
    assert saving_of(some).tokens == Tokens(3_000)


def test_a_line_in_the_prompt_costs_its_tokens_in_every_session() -> None:
    kept = with_upkeep(TRIAL, tokens_each=30, sessions=500)
    assert kept.all.tokens == Tokens(135_000)
    assert kept.all.dollars is None
    assert not weigh(a_case(times=45), kept).goes
    assert weigh(a_case(times=46), kept).goes


def test_a_line_in_the_prompt_is_not_free_where_a_trial_is_paid() -> None:
    """60,000 tokens of the prompt at the price of the 120,000 of the trial."""
    paid = Costs(Amount.of(1.2, 120_000, 0.0))
    kept = with_upkeep(paid, tokens_each=100, sessions=600)
    assert (kept.upkeep.dollars, kept.all.dollars) == (Dollars(0.6), Dollars(1.8))
    for times, goes in ((36, False), (37, True)):
        worth = weigh(a_case(times=times, cost=0.05), kept)
        assert (worth.measure, worth.goes) == (DOLLARS, goes)
    # Nobody knows the price of a token when nobody knows how many there were.
    unknown = with_upkeep(Costs(Amount.of(1.2, None)), tokens_each=100, sessions=600)
    assert unknown.all.dollars is None
    # A model on this computer costs nothing here either, and neither does a change without a line.
    free = with_upkeep(Costs(Amount.of(0.0, 120_000, 0.0)), tokens_each=100, sessions=600)
    assert free.all.dollars == Dollars(0)
    assert with_upkeep(paid, tokens_each=0, sessions=600).all.dollars == Dollars(1.2)


def test_safety_goes_first_then_correctness_then_what_saves_most() -> None:
    def worth(lane: str, each: int, dollars: float | None = None) -> Worth:
        return Worth(lane, 100, Amount.of(dollars, each, 0.0), Costs(Amount.of(0.0, 1_000, 0.0)))

    little, much = a_case(times=3), a_case(times=4)
    wrong, unsafe = a_case(WRONG_TOOL), a_case(CONTEXT_LOSS)
    waits, unknown = a_case(times=5), a_case(times=6)
    found = [
        (waits, Worth(SAVING, 1, Amount.of(None, 1), Costs(Amount.of(0.0, 1_000, 0.0)))),
        (unknown, Worth(SAVING, 100, Amount.of(None, None), Costs(Amount.of(0.0, 1_000, 0.0)))),
        (little, worth(SAVING, 20)),
        (much, worth(SAVING, 5_000)),
        (wrong, worth(CORRECTNESS, 1)),
        (unsafe, worth(SAFETY, 1)),
    ]
    ranked = rank(found)
    assert [case for case, _ in ranked.cases] == [unsafe, wrong, much, little, waits, unknown]
    assert ranked.by == TOKENS
    assert rank(list(reversed(found))).cases == ranked.cases
    # Money is the measure only when all have a price.
    cheap, dear = worth(SAVING, 9_000, 0.1), worth(SAVING, 20, 0.9)
    priced = rank([(little, cheap), (much, dear)])
    assert ([case for case, _ in priced.cases], priced.by) == ([much, little], DOLLARS)
    assert rank([]).by == TOKENS
