"""The work of suite B in this program as it is, without a mistake (plan §11.5, B1, B2 and B4).

What goes wrong in a scenario has to come from its mistake. If the same work failed here too, a
story could not say what the mistake has done, and no repair could end it well.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_experiments.core.cases import load_cases
from harness_experiments.core.repair import Repair
from harness_experiments.pilot.person import Work
from tests.harness_experiments.pilot_support import a_bench

CASES = load_cases()


@pytest.mark.parametrize("name", [case.id for case in CASES.cases])
def test_without_a_mistake_the_person_gets_what_they_ask_for(
    name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    kinds: tuple[Work, ...] = ("weak", "usual")
    with a_bench(tmp_path, monkeypatch) as bench:
        case = CASES.named(name)
        story = Repair(CASES, case, bench)
        with story.served() as person:
            story.prepares(person)
            done = [story.talk(person, number, work) for number, work in enumerate(kinds, start=1)]
    # A language of code has something to say where the work is about code, and there alone, as
    # `test_core_person.py` shows.
    told = [("succeeded", not case.language or work == "weak") for work in kinds]
    assert [(one.state, one.is_told) for one in done] == told
