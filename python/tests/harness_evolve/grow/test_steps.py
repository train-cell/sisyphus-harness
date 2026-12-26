"""What a person reads while `grow` works (decision D40): each step once, in the order in which it
happens, in one language. The kernel and the kit are the real ones; the model is played (stands in:
the model, in `grow_support.a_writer`)."""

from __future__ import annotations

import re
import string
from dataclasses import replace
from pathlib import Path

import pytest
from harness_evolve.grow import words
from harness_evolve.grow.grow import Grown
from harness_memory.distill.clean import _FORMS
from tests.harness_evolve.grow.grow_support import a_writer, able, grow
from tests.harness_evolve.propose.propose_support import Desk, desk

__all__ = ["desk"]
STEPS = {
    "en": ("looked: ", "asking small ", "it wrote: ", "stored as ", "checked: "),
    "el": ("κοίταξα: ", "ζητώ από το small ", "έγραψε: ", "αποθηκεύτηκε ως ", "ελέγχθηκε: "),
}


@pytest.mark.parametrize("language", ["en", "el"])
def test_each_step_is_said_once_in_order_in_the_language_of_the_person(
    desk: Desk, tmp_path: Path, language: str
) -> None:
    case = replace(able(desk), language=language)
    told: list[str] = []
    outcome = grow(desk, a_writer(tmp_path), case, progress=told.append)
    assert isinstance(outcome, Grown), outcome
    assert len(told) == len(STEPS[language]), told
    for line, start in zip(told, STEPS[language], strict=True):
        assert line.startswith(start), (line, start)
        # Names of tools and candidates are the same in both languages.
        assert (re.search("[α-ω]", line) is not None) is (language == "el"), line
    receipt = outcome.receipt
    assert outcome.candidate_id in told[3]
    assert f"{receipt['negative_refused']} " in told[4]
    assert f"{receipt['checks_passed']} " in told[4]


def _pairs() -> list[tuple[str, tuple[str, str]]]:
    found = [
        (name, value)
        for name, value in vars(words).items()
        if name.isupper() and isinstance(value, tuple) and isinstance(value[0], str)
    ]
    found += [(f"UNINSTALL {n}", one) for n, one in enumerate(words.UNINSTALL)]
    return found + [(" ".join(key), one) for key, one in words.IS_THERE.items()]


def test_every_text_is_there_in_both_languages_with_the_same_places() -> None:
    def places(text: str) -> set[str]:
        return {name for _, name, _, _ in string.Formatter().parse(text) if name}

    pairs = _pairs()
    assert len(pairs) > 35
    for name, (english, greek) in pairs:
        assert re.search("[α-ωά-ώ]", greek), name
        assert not re.search("[α-ωά-ώ]", english), name
        assert places(english) == places(greek), name


def test_every_kind_of_private_thing_has_a_greek_name() -> None:
    assert set(words.PRIVATE_KINDS) == {kind for kind, _ in _FORMS}
