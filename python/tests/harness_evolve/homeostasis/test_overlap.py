"""Plugins that say nearly the same, found with the curator's words on the real kernel (plan H3)."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from harness_evolve.homeostasis.account import Account, read
from harness_evolve.homeostasis.overlap import twins, with_overlap
from tests.harness_evolve.homeostasis.kernel_support import a_kernel_on_a_clock, install_files
from tests.harness_memory.memory_support import Lab

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
# The curator's marks are the single words of a text with fewer than six content words, and runs
# of three words in a row for a longer one, so a short text and a long one never share a mark.
# These texts all have six or more content words, so each pair is compared the curator's way.
GREEK = "Κανόνες για τους τόνους και τις λέξεις της ελληνικής γλώσσας στο κείμενο."
GREEK_NEAR = GREEK + " σήμερα."
ENGLISH = "Rules for the accents and the words of the English language in the tokenizer."
ENGLISH_NEAR = ENGLISH + " too."
OTHER = "Keep the calendar of the weekly meetings with the team in the morning."


@pytest.fixture
def lab() -> Iterator[Lab]:
    with a_kernel_on_a_clock() as (kernel_lab, _clock):
        yield kernel_lab


def _plugin(lab: Lab, organ_id: str, kind: str, purpose: str) -> None:
    organ = {"organ_id": organ_id, "purpose": purpose, "prompt_cost_tokens": 10}
    install_files(
        lab,
        organ_id,
        kind,
        {"organ.json": json.dumps(organ, ensure_ascii=False).encode("utf-8")},
    )


def _accounts(lab: Lab) -> list[Account]:
    return read(lab.system, lab.home, NOW).accounts


def test_two_greek_plugins_that_say_the_same_are_twins(lab: Lab) -> None:
    _plugin(lab, "greek-one", "context_policy", GREEK)
    _plugin(lab, "greek-two", "context_policy", GREEK_NEAR)
    _plugin(lab, "meetings", "context_policy", OTHER)
    found = twins(lab.system, _accounts(lab))
    assert [(t.one, t.other) for t in found] == [("greek-one", "greek-two")]
    assert found[0].likeness >= 0.5


def test_english_plugins_that_say_the_same_are_twins(lab: Lab) -> None:
    _plugin(lab, "english-one", "context_policy", ENGLISH)
    _plugin(lab, "english-two", "context_policy", ENGLISH_NEAR)
    found = twins(lab.system, _accounts(lab))
    assert [(t.one, t.other) for t in found] == [("english-one", "english-two")]


def test_a_mixed_pair_is_found_when_the_words_are_the_same(lab: Lab) -> None:
    mixed = "Κανόνες for the accents και the words of the English language in the tokenizer."
    _plugin(lab, "mixed-one", "context_policy", mixed)
    _plugin(lab, "mixed-two", "context_policy", mixed + " ok")
    found = twins(lab.system, _accounts(lab))
    assert [(t.one, t.other) for t in found] == [("mixed-one", "mixed-two")]


def test_different_topics_are_not_twins(lab: Lab) -> None:
    _plugin(lab, "greek", "context_policy", GREEK)
    _plugin(lab, "meetings", "context_policy", OTHER)
    assert twins(lab.system, _accounts(lab)) == []


def test_the_same_words_in_another_kind_are_not_twins(lab: Lab) -> None:
    _plugin(lab, "policy", "context_policy", ENGLISH)
    _plugin(lab, "profile", "tokenizer_profile", ENGLISH_NEAR)
    assert twins(lab.system, _accounts(lab)) == []


def test_each_account_names_the_plugins_that_say_nearly_the_same(lab: Lab) -> None:
    _plugin(lab, "greek-one", "context_policy", GREEK)
    _plugin(lab, "greek-two", "context_policy", GREEK_NEAR)
    _plugin(lab, "meetings", "context_policy", OTHER)
    accounts = _accounts(lab)
    named = {a.organ_id: a.overlap for a in with_overlap(accounts, twins(lab.system, accounts))}
    assert named == {"greek-one": ("greek-two",), "greek-two": ("greek-one",), "meetings": ()}
