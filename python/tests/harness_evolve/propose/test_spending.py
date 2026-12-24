"""Whether the rest of a trial still fits into its money (plan §10.6, §11.3). The journals are those
of the real arena, and only what the arm says that it has used is made up."""

from __future__ import annotations

import json
import os
from collections.abc import Callable
from dataclasses import replace
from datetime import date
from pathlib import Path

import pytest
from harness_eval.arena.adapters import load_arms
from harness_eval.arena.runner import run_suite
from harness_eval.arena.task import load_suite
from harness_eval.usage.prices import Price, PriceTable
from harness_evolve.economics.used import ROOM, Spending, Used, used_by
from tests.harness_eval.arena.arena_kit import SETTINGS, Bench, arm, arms_file

CANDIDATE = "cand-1"
MODEL = "local/one"
# A million tokens cost ten dollars, so a thousand cost one cent.
PRICE = Price(10.0, 10.0, 10.0, writes_billed_as_input=True)
PRICES = PriceTable("a table for this test", date(2026, 12, 1), {MODEL: PRICE})


def uses(usual: int, dear: int, flag: Path) -> str:
    """The first attempt uses more than all others. stands in: a model that runs in a circle."""
    return (
        "import json, os, sys\nsys.stdin.read()\n"
        f"tokens = {dear} if os.path.exists({str(flag)!r}) else {usual}\n"
        f"if tokens == {dear}: os.unlink({str(flag)!r})\n"
        "print(json.dumps({'usage': {'input_tokens': tokens, 'output_tokens': 0, "
        "'total_tokens': tokens, 'input_tokens_details': {'cached_tokens': 0}, "
        "'output_tokens_details': {'reasoning_tokens': 0}}}))\n"
        "print(json.dumps({'final_text': 'done'}))\n"
    )


def a_trial(root: Path, *, is_local: bool, stops: Callable[[], str | None] | None = None) -> Path:
    """Four attempts: one of 20,000 tokens and three of 2,000. Each may use 5,000."""
    bench, flag = Bench(root), root / "flag"
    flag.touch()
    folder = root / "home" / "evals" / "trials" / f"open-{CANDIDATE}"
    folder.mkdir(parents=True)
    (folder / "arms.json").write_text(json.dumps([{"local": is_local}]))
    _each(folder, 5_000)
    entry = arm("now", uses(2_000, 20_000, flag), usage_dialect="openai_responses", model_id=MODEL)
    run_suite(
        load_suite(bench.suite_dir),
        load_arms(arms_file(bench.arms, entry | {"local": is_local})),
        out=folder / "usual-regression-0",
        settings=replace(SETTINGS, repeat=4),
        allow_live=frozenset({"now"}),
        tmp_base=bench.tmp,
        host_env=dict(os.environ),
        prices=PRICES,
        stops=stops,
    )
    return folder


def _each(folder: Path, tokens: int) -> None:
    (folder / ROOM).write_text(json.dumps({"tokens_each": tokens}))


def test_one_dear_attempt_is_paid_by_the_others_or_ends_the_trial(tmp_path: Path) -> None:
    folder = a_trial(tmp_path, is_local=True)
    home = tmp_path / "home"
    assert used_by(home, CANDIDATE) == Used(26_000, 0.0, 4)

    def says(tokens: int, attempts: int = 10) -> str | None:
        caps = {"max_tokens": tokens, "max_cost_usd": 0.0}
        return Spending(home, CANDIDATE, caps, attempts).is_too_much()

    # Six attempts are left, and they may use 30,000 together.
    assert says(56_000) is None
    why = says(55_999)
    assert why is not None
    assert "26,000 of the 55,999 tokens" in why
    assert "for 6 more attempts" in why
    # When no attempt has gone over its part, all of them together fit.
    _each(folder, 20_000)
    assert says(55_999) is None


def test_money_has_a_part_for_each_attempt_too(tmp_path: Path) -> None:
    """The four attempts have cost 26 cents. With a model of this computer nothing costs money."""
    a_trial(tmp_path, is_local=False)
    home = tmp_path / "home"
    assert used_by(home, CANDIDATE).cost_usd == pytest.approx(0.26)

    def says(dollars: float | None) -> str | None:
        caps = {"max_tokens": 10**9, "max_cost_usd": dollars}
        return Spending(home, CANDIDATE, caps, 10).is_too_much()

    assert says(0.66) is None
    assert says(None) is None
    why = says(0.64)
    assert why is not None and "0.26 of the 0.64 dollars" in why


def test_a_journal_that_grows_is_read_again(tmp_path: Path) -> None:
    """The runner asks the same one before each attempt, as in a trial."""
    caps = {"max_tokens": 56_000, "max_cost_usd": None}
    watch = Spending(tmp_path / "home", CANDIDATE, caps, 10)
    answers: list[str | None] = []

    def ask() -> None:
        answers.append(watch.is_too_much())

    folder = a_trial(tmp_path, is_local=True, stops=ask)
    # After the dear one 36,000 tokens are left, and nine more attempts may use 45,000.
    assert [answer is None for answer in answers] == [True, False, False, False]
    assert "20,000 of the 56,000 tokens" in str(answers[1])
    assert "24,000 of the 56,000 tokens" in str(answers[3])
    # The other three have used so little that it fits again, until the next run is dear too.
    assert watch.is_too_much() is None
    more = Bench(tmp_path / "more")
    entry = arm("now", uses(9_000, 1, tmp_path / "no"), usage_dialect="openai_responses")
    more.run(entry | {"local": True, "model_id": MODEL})
    more.out.rename(folder / "usual-regression-1")
    assert watch.is_too_much() is not None


def test_before_a_trial_nothing_is_too_much(tmp_path: Path) -> None:
    caps = {"max_tokens": 1, "max_cost_usd": 0.0}
    assert Spending(tmp_path, CANDIDATE, caps, 10).is_too_much() is None
