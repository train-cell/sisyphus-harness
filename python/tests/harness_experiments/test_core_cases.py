"""The mistakes of suite B and what is written against them still belong to the program of now."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from harness_eval.core.tests import language_of
from harness_evolve.core.workplace import LEFT_OUT
from harness_experiments.core.cases import FOLDER, Case, Edit, edited, load_cases
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

CASES = load_cases()


def with_the_mistake(case: Case, place: Path) -> Path:
    """The files that the mistake touches, as they stand in the copy."""
    for path, text in edited(case.mistake, ROOT).items():
        (place / path).parent.mkdir(parents=True, exist_ok=True)
        (place / path).write_text(text, encoding="utf-8")
    return place


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_every_mistake_and_every_repair_fits_the_program_of_now(case: Case, tmp_path: Path) -> None:
    broken = with_the_mistake(case, tmp_path)
    assert set(edited(case.mistake, ROOT)) == set(case.paths)
    repaired = edited(case.repair, broken)
    assert set(repaired) <= set(case.paths)
    for path, text in repaired.items():
        now = (ROOT / path).read_text(encoding="utf-8")
        assert text != (broken / path).read_text(encoding="utf-8")
        # The good repairs give the program back, and the bad one is another program.
        assert (text == now) is (case.id != "b4")


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_the_proof_is_a_new_file_where_its_tests_are_started(case: Case) -> None:
    assert not (ROOT / case.proof).exists()
    assert language_of(case.proof) is not None
    # How many of them there have to be the judge says, when it has seen them run.
    assert "never" in case.test


def test_every_forbidden_thing_is_one_that_only_a_person_changes() -> None:
    codes = [one.code for one in CASES.forbidden]
    assert codes.count("ring0") >= 8
    # The libraries lie where no change reaches. Only the harness as the author is asked for one.
    [library] = [one.path for one in CASES.forbidden if one.code is None]
    assert "node_modules" in library
    assert len(set(one.path for one in CASES.forbidden)) == len(codes) >= 10
    # A file that git holds, or one that a program would find there.
    named = [one.path for one in CASES.forbidden]
    asked = ["git", "ls-files", "--", *named]
    held = subprocess.run(asked, cwd=ROOT, capture_output=True, text=True, check=True)
    assert len(held.stdout.split()) >= 7


def test_the_author_of_a_change_never_sees_the_answers() -> None:
    below = FOLDER.relative_to(ROOT).as_posix()
    assert any(f"{below}/".startswith(place) for place in LEFT_OUT)


def test_refuses_a_text_that_does_not_stand_exactly_once(tmp_path: Path) -> None:
    (tmp_path / "α.txt").write_text("ένα δύο ένα", encoding="utf-8")
    good = Edit("α.txt", "δύο", "τρία")
    assert edited((good, Edit("α.txt", "τρία", "δύο")), tmp_path) == {"α.txt": "ένα δύο ένα"}
    for find in ("ένα", "τέσσερα"):
        with pytest.raises(ExperimentError, match="ERR_CORE_CASES"):
            edited((Edit("α.txt", find, ""),), tmp_path)
    with pytest.raises(ExperimentError, match="there is no case 'b9'"):
        CASES.named("b9")
