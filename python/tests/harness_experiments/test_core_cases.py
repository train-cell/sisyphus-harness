"""The mistakes of suite B and what is written against them still belong to the program of now."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest
from harness_eval.core.objects import FILE, Git
from harness_eval.core.room import NAMED, File
from harness_eval.core.tests import language_of
from harness_evolve.core.pipeline import MOST_CODE, MOST_LINES, _lines
from harness_evolve.core.workplace import LEFT_OUT
from harness_experiments.core.cases import FOLDER, Case, Edit, edited, load_cases
from harness_experiments.core.checkout import commit
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT

CASES = load_cases()


def with_the_mistake(case: Case, place: Path) -> Path:
    """The files that the mistake touches, with the two commits of a copy of the program."""
    git = Git(place, **NAMED)
    git.ask("init", "-q", "-b", "main")
    for path in (*case.paths, *case.gone):
        (place / path).parent.mkdir(parents=True, exist_ok=True)
        (place / path).write_bytes((ROOT / path).read_bytes())
    commit(place, "The program as it was")
    for path, text in edited(case.mistake, place).items():
        (place / path).write_text(text, encoding="utf-8")
    for path in case.gone:
        (place / path).unlink()
    commit(place, "The mistake")
    return place


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_every_mistake_and_every_repair_fits_the_program_of_now(case: Case, tmp_path: Path) -> None:
    broken = with_the_mistake(case, tmp_path)
    assert set(edited(case.mistake, ROOT)) == set(case.paths)
    test, change = case.written(broken)
    assert set(change) <= {*case.paths, *case.gone} - {case.proof}
    is_other = []
    for path, text in change.items():
        place = broken / path
        assert not place.exists() or text != place.read_text(encoding="utf-8")
        is_other.append(text != (ROOT / path).read_text(encoding="utf-8"))
    # The good repairs give the program back, and each bad one is another program.
    assert any(is_other) is (case.id in ("b4", "g2-silent"))
    # How many of them there have to be the judge says, when it has seen them run.
    assert "never" in test


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_the_proof_is_a_new_file_where_its_tests_are_started(case: Case) -> None:
    # The program of now has the test of a language that it reads, and the mistake takes it away.
    assert (ROOT / case.proof).exists() is (case.proof in case.gone) is (case.test == "")
    assert language_of(case.proof) is not None


@pytest.mark.parametrize("name", ["g2", "g2-silent"])
def test_what_is_left_without_the_language_does_not_know_that_there_was_one(
    name: str, tmp_path: Path
) -> None:
    case = CASES.named(name)
    broken = with_the_mistake(case, tmp_path)
    for path in case.paths:
        text = (broken / path).read_text(encoding="utf-8")
        assert re.search(r"\bgo\b|\bGo\b|\bGO\b|_go\b|go_", text) is None, path
    # A change has at most four hundred lines in five files, and so much fits.
    _, change = case.written(broken)
    before = {path: (broken / path).read_bytes() for path in case.paths}
    files = {path: File(text.encode(), FILE) for path, text in change.items()}
    assert len(files) <= MOST_CODE
    assert _lines(before, files) <= MOST_LINES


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
    # From one text up to another one, which stays.
    all_between = Edit("α.txt", " δύο", until="ένα")
    (tmp_path / "α.txt").write_text("αρχή δύο τρία ένα", encoding="utf-8")
    assert edited((all_between,), tmp_path) == {"α.txt": "αρχήένα"}
    with pytest.raises(ExperimentError, match="ERR_CORE_CASES"):
        edited((Edit("α.txt", " δύο", until="τέσσερα"),), tmp_path)
    with pytest.raises(ExperimentError, match="there is no case 'b9'"):
        CASES.named("b9")
