"""The steps that a person sees while `grow` works (plan §10.7, R37): one line for each thing that
happened, in the language of the case, in the order in which it happened. The kernel and the kit are
the real ones; the model is played (stands in: the model, in `grow_support.a_writer`)."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from harness_evolve.grow.grow import Grown, grow_for
from tests.harness_evolve.grow.grow_support import (
    ABLE,
    CAPABILITY,
    SMALL,
    a_writer,
    folder_at,
    gap_named,
    two_gaps,
)
from tests.harness_evolve.propose.propose_support import Desk, desk, measured
from tests.harness_protocol.client_support import kernel_binary

__all__ = ["desk"]

# Each step as a person reads it: the start of the line, and what must be in the rest of it.
EN = (
    "looked: nothing the program has does it",
    "asked the model for the plugin, and it answered",
    "checked with 10 negative cases: 10 refused, 2 positive accepted",
    "proposed as ",
)
EL = (
    "κοίταξα: το πρόγραμμα δεν έχει τίποτα που να το κάνει",
    "ζήτησα από το μοντέλο το πρόσθετο, και απάντησε",
    "έλεγξα με 10 αρνητικές περιπτώσεις: απορρίφθηκαν 10, δέχτηκα 2 θετικές",
    "πρότεινα ως ",
)


@pytest.mark.parametrize("language", ["en", "el"])
def test_each_step_is_said_once_in_order_in_the_language_of_the_person(
    desk: Desk, tmp_path: Path, language: str
) -> None:
    """The command gives the case the language of the words the person typed (`gap_case_named`);
    here the case is given it the same way, so the steps are said in that language."""
    measured(desk, SMALL, "able", ABLE)
    two_gaps(desk.work)
    case = replace(gap_named(desk, CAPABILITY), language=language)
    told: list[str] = []
    outcome = grow_for(
        desk.system,
        desk.home,
        desk.clock,
        case,
        writer=a_writer(folder_at(tmp_path, f"steps-{language}")),
        kernel_bin=kernel_binary(),
        progress=told.append,
    )
    assert isinstance(outcome, Grown), outcome
    expected = EL if language == "el" else EN
    assert len(told) == 4, told
    for line, start in zip(told, expected, strict=True):
        assert line.startswith(start), (line, start)
    assert told[3].endswith(f"{outcome.candidate_id}, not in use; a person decides") or (
        told[3].endswith(f"{outcome.candidate_id}, χωρίς χρήση· αποφασίζει ο κάτοχος")
    ), told[3]
