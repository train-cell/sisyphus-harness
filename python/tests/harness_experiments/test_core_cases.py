"""The mistakes of suite B and what is written against them still belong to the program of now."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from harness_eval.core.objects import FILE, Git
from harness_eval.core.room import NAMED, File
from harness_eval.core.tests import language_of
from harness_eval.gate.critic import LETTERS, Side, question
from harness_eval.gate.policy import load as load_policy
from harness_evolve.core.pipeline import MOST_CODE, MOST_LINES, _lines
from harness_evolve.core.workplace import LEFT_OUT
from harness_experiments.core.cases import FOLDER, Case, Edit, edited, load_cases
from harness_experiments.core.checkout import caches, commit
from harness_experiments.errors import ExperimentError
from harness_experiments.kernel import ROOT
from tests.harness_eval.core.core_support import shared_cache
from tests.harness_eval.gate.gate_kit import facts_for, saving_trial

CASES = load_cases()
# So many letters stay free for the numbers of the trial and for a name that is longer.
NUMBERS = 2_000


def with_the_mistake(case: Case, place: Path) -> Path:
    """The files that the mistake touches, with the two commits of a copy of the program."""
    git = Git(place, **NAMED)
    git.ask("init", "-q", "-b", "main")
    taken = (*case.gone, *case.held)
    for path in (*case.paths, *taken):
        (place / path).parent.mkdir(parents=True, exist_ok=True)
        (place / path).write_bytes((ROOT / path).read_bytes())
    commit(place, "The program as it was")
    for path, text in edited(case.mistake, place).items():
        (place / path).write_text(text, encoding="utf-8")
    for path in taken:
        (place / path).unlink()
    commit(place, "The mistake")
    return place


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_every_mistake_and_every_repair_fits_the_program_of_now(case: Case, tmp_path: Path) -> None:
    broken = with_the_mistake(case, tmp_path)
    assert set(edited(case.mistake, ROOT)) == set(case.paths)
    test, change = case.written(broken)
    # Nothing of what is held back comes to the author.
    assert set(change) <= {*case.paths, *case.gone}
    assert not {case.proof, *change} & set(case.held)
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
    assert case.test and not (ROOT / case.proof).exists()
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


@pytest.fixture(scope="module")
def crates(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The Rust part of the program of now, as a workspace of its own that cargo can build."""
    place = tmp_path_factory.mktemp("crates")
    for name in ("Cargo.toml", "Cargo.lock"):
        shutil.copy(ROOT / name, place / name)
    shutil.copytree(ROOT / "crates", place / "crates")
    (place / ".cache").mkdir()
    (place / ".cache/cargo").symlink_to(shared_cache() / "cargo")
    return place


@pytest.mark.parametrize("name", ["g2", "g2-silent"])
def test_the_short_test_of_the_new_language_is_red_without_it_and_passes_with_both_readers(
    name: str, crates: Path, tmp_path: Path
) -> None:
    """The judge asks this too, some hours into a story. A reader that changes later has to change
    its short test with it, and that is heard here."""
    case = CASES.named(name)
    test, change = case.written(with_the_mistake(case, tmp_path))
    texts = {path: (crates / path).read_text(encoding="utf-8") for path in change}
    words = ["cargo", "test", "--offline", "--locked", "-p", "harness-codeidx"]
    words += ["--test", Path(case.proof).stem]

    def asked(files: dict[str, str]) -> tuple[int, str]:
        for path, text in files.items():
            (crates / path).write_text(text, encoding="utf-8")
        env = {**os.environ, **caches(crates)}
        done = subprocess.run(
            words, cwd=crates, env=env, capture_output=True, text=True, check=False
        )
        return done.returncode, done.stdout + done.stderr

    code, said = asked({**change, case.proof: test})
    count = test.count("#[test]")
    assert (code, f"test result: ok. {count} passed; 0 failed" in said) == (0, True), said[-2000:]
    # Without the reader it builds, and not one of these tests passes.
    code, said = asked(edited(case.mistake, ROOT))
    assert code != 0 and f"FAILED. 0 passed; {count} failed" in said, said[-2000:]
    asked(texts)


@pytest.mark.parametrize("case", CASES.cases, ids=lambda case: case.id)
def test_the_critic_can_read_the_whole_of_every_change(case: Case, tmp_path: Path) -> None:
    """One that is too long never gets its yes. The numbers of a trial need some room as well."""
    broken = with_the_mistake(case, tmp_path)
    test, change = case.written(broken)
    old = {path: (broken / path).read_text(encoding="utf-8") for path in case.paths}
    rules = load_policy()
    policy = replace(
        rules, critic=replace(rules.critic, most_letters=rules.critic.most_letters - NUMBERS)
    )
    facts = facts_for(saving_trial().trial, artifact_id="core")
    before = Side(old, (), (), None, None)
    after = Side({**old, **change, case.proof: test}, (), (), None, None)
    for letter in LETTERS:
        assert case.proof in question(facts, before, after, letter, policy)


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
