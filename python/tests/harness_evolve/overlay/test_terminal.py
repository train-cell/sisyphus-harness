"""`overlay` as a person types it (plan H12): the command line of a copy of the program, in both
languages. It works in the checkout out of which it runs, so it is the one of the copy."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.overlay.names import BRANCH
from harness_evolve.overlay.standing import look
from tests.harness_eval.core import share
from tests.harness_evolve.core.core_bench import CoreBench, a_core_bench
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import Repo, an_installation, ran, typed
from tests.harness_protocol.client_support import keep_secrets

GREEK, ENGLISH = "el_GR.UTF-8", "en_US.UTF-8"


@pytest.fixture
def bench(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[CoreBench]:
    for made in a_core_bench(an_installation(tmp_path_factory), tmp_path, monkeypatch):
        keep_secrets(made.desk.home)
        yield made


def test_it_shows_first_and_acts_only_after_a_yes(bench: CoreBench) -> None:
    root, repo = bench.checkout.root, Repo(bench.checkout.root)
    code, said = typed(bench, "overlay")
    assert (code, "Δεν υπάρχει ακόμη overlay" in said) == (0, True), said
    code, said = typed(bench, "overlay", language=ENGLISH)
    assert (code, "There is no overlay yet" in said) == (0, True), said

    repo.put({"docs/νέο.md": "νέο\n", share.CODE: share.REPAIRED})
    code, said = typed(bench, "overlay", "begin")
    assert (code, f"Υπάρχουν αλλαγές χωρίς commit: {share.CODE}" in said) == (7, True), said
    # Nobody sits at this terminal, so without the word `--yes` it only says what it would do.
    before = (repo.git.commit(), repo.on_disk())
    code, said = typed(bench, "overlay", "begin", "--with-edits")
    assert (code, "Αρχίζει ένα κλαδί" in said, "(2 αρχεία)" in said) == (3, True, True), said
    assert (repo.git.commit(), repo.on_disk(), look(root).branch) == (*before, "main")

    code, said = typed(bench, "overlay", "begin", "--with-edits", "--yes")
    assert (code, "Το overlay άρχισε" in said) == (0, True), said
    assert (look(root).branch, repo.on_disk()) == (BRANCH, before[1])
    code, said = typed(bench, "overlay")
    assert (code, "Manual changes" in said, before[0][:12] in said) == (0, True, True), said


@pytest.mark.parametrize(
    ("words", "code", "greek", "english"),
    [
        (("begin",), 2, "Το overlay υπάρχει ήδη", "the overlay is there already"),
        (("take", "cand-άλλη"), 2, "δεν λέγεται cand-άλλη", "no accepted change is called"),
        (("drop", "cand-x"), 2, "Η αλλαγή cand-x δεν είναι στο overlay", "is not in the overlay"),
        # A word that looks like an option, and one that leads out of the folder of the bundles.
        (("take", "--", "--onto"), 2, "δεν λέγεται --onto", "is called --onto"),
        (("take", "../../evals"), 2, "δεν λέγεται ../../evals", "is called ../../evals"),
        (("take",), 2, "needs CHANGE", "needs CHANGE"),
        (("begin", "--release"), 2, "--release", "--release"),
    ],
)
def test_a_refusal_has_its_exit_code_and_the_language_of_the_person(
    begun: CoreBench, words: tuple[str, ...], code: int, greek: str, english: str
) -> None:
    for language, sentence in ((GREEK, greek), (ENGLISH, english)):
        found, said = typed(begun, "overlay", words[0], "--yes", *words[1:], language=language)
        assert (found, sentence in said) == (code, True), said


@pytest.fixture(scope="module")
def begun(tmp_path_factory: pytest.TempPathFactory) -> Iterator[CoreBench]:
    with pytest.MonkeyPatch.context() as monkeypatch:
        made = an_installation(tmp_path_factory)
        for bench in a_core_bench(made, tmp_path_factory.mktemp("author"), monkeypatch):
            keep_secrets(bench.desk.home)
            assert typed(bench, "overlay", "begin", "--yes")[0] == 0
            yield bench


def test_a_program_reads_the_same_as_json(begun: CoreBench) -> None:
    said = _json(begun, "overlay", "--json")
    assert (said["is_on_it"], said["branch"], said["own"]) == (True, BRANCH, [])
    refused = _json(begun, "overlay", "drop", "cand-x", "--yes", "--json", code=2)
    assert refused["error"]["code"] == "ERR_NOT_FOUND_IN_OVERLAY"


def _json(bench: CoreBench, *words: str, code: int = 0) -> Json:
    done = ran(bench, *words, language=GREEK)
    assert done.returncode == code, done.stderr
    said: Json = json.loads(done.stdout)
    return said
