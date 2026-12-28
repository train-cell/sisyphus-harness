"""`overlay update` and `overlay back` as a person types them (plan §16.2, H12): the command line of
their own copy of the program, which is the one that changes. What can go wrong with the files is
tried in `test_update.py`."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from harness_evolve.overlay.names import LEFT
from tests.harness_evolve.observe.evolve_support import Json
from tests.harness_evolve.overlay.overlay_support import at_terminal, ran, typed
from tests.harness_evolve.overlay.place import RED, TEXT, Place, a_place, text

GREEK, ENGLISH = "el_GR.UTF-8", "en_US.UTF-8"
GUARD = "crates/harness-guards/src/lib.rs"


@pytest.fixture
def place(
    tmp_path_factory: pytest.TempPathFactory, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Place]:
    yield from a_place(tmp_path_factory, tmp_path, monkeypatch)


def test_a_person_changes_to_a_release_and_back(place: Place) -> None:
    bench, repo = place.bench, place.repo
    mine = repo.commit({TEXT: text(_2="δική μου δεύτερη")}, "Οι δικές μου γραμμές")
    place.releases("v2", {TEXT: text(_11="νέα ενδέκατη")})
    source = ("overlay", "update", "--from", str(place.public.root))
    before = place.stands()

    code, said = typed(bench, "overlay", "update")
    assert (code, "Πες πού είναι η νέα έκδοση" in said) == (2, True), said
    # Without a yes it says what it would do. Nobody sits here who could give it.
    for language, sentences in (
        (
            GREEK,
            (
                "Η έκδοση v2 μπαίνει κάτω από τις αλλαγές σου, στη θέση της v1",
                "Η δική σου αλλαγή μένει: Οι δικές μου γραμμές",
                TEXT,
                "μπορεί να πάρει ώρες",
                "διαβάζουν και γράφουν ό,τι κι εσύ",
            ),
        ),
        (
            ENGLISH,
            (
                "The release v2 comes under your changes, in the place of v1",
                "Your own change stays on it: Οι δικές μου γραμμές",
                TEXT,
                "can take hours",
                "can read and write everything that you can",
            ),
        ),
    ):
        code, said = typed(bench, *source, language=language)
        assert code == 3, said
        for sentence in sentences:
            assert sentence in said, said
        assert place.stands() == before

    # This checkout itself stands on the own changes, and they are no release.
    here = ("overlay", "update", "--from", str(repo.root))
    code, said = typed(bench, *here)
    assert (code, "αυτό δεν είναι έκδοση" in said, "v1" in said) == (2, True, True), said
    code, said = typed(bench, *here, language=ENGLISH)
    assert (code, "that is no release" in said, "v1" in said) == (2, True, True), said

    # A no at the terminal changes nothing either.
    code, said = at_terminal(bench, source, ("Να ελεγχθεί και να αλλάξουμε σε αυτήν;", "όχι"))
    assert (code, place.stands() == before) == (3, True), said
    code, said = at_terminal(bench, source, ("Να ελεγχθεί και να αλλάξουμε σε αυτήν;", "ναι"))
    assert code == 0, said
    for sentence in ("1 από 3", "2 από 3", "3 από 3", "πατάει τώρα στην έκδοση v2", "overlay back"):
        assert sentence in said, said
    assert (repo.root / TEXT).read_text("utf-8") == text(_2="δική μου δεύτερη", _11="νέα ενδέκατη")
    place.is_whole(repo.git.commit())
    code, said = typed(bench, *source, "--yes")
    assert (code, "Το overlay πατάει ήδη στην έκδοση v2" in said) == (2, True), said

    # Back, with something in between: it is said by its name, and it stays in git.
    later = repo.commit({"docs/μετά.md": "μετά\n"}, "Κάτι μετά")
    code, said = typed(bench, "overlay", "back")
    assert (code, "στην έκδοση v1" in said, "Κάτι μετά" in said) == (3, True, True), said
    assert f"{LEFT}… " in said, "no name that is not there after the yes"
    assert repo.git.commit() == later
    code, said = typed(bench, "overlay", "back", "--yes")
    assert (code, "πατάει πάλι στην έκδοση v1" in said) == (0, True), said
    place.is_whole(mine)
    left = repo.git.line("for-each-ref", "--format=%(refname)", LEFT)
    assert (left in said, repo.git.commit(left)) == (True, later), said
    code, said = typed(bench, "overlay", "back", "--yes", language=ENGLISH)
    assert (code, "no earlier state is kept" in said) == (2, True), said


def test_a_refusal_says_whose_lines_they_are_and_how_it_goes_on(place: Place) -> None:
    bench, repo = place.bench, place.repo
    source = ("overlay", "update", "--yes", "--from", str(place.public.root))
    own = repo.commit({TEXT: text(_5="η δική μου πέμπτη")}, "Η πέμπτη μου")
    place.releases("v2", {TEXT: text(_5="η πέμπτη της έκδοσης")})
    before = place.stands()
    code, said = typed(bench, *source)
    assert code == 7, said
    for sentence in (f"{own[:12]} Η πέμπτη μου", TEXT, "git merge --no-ff", "στο ίδιο σημείο"):
        assert sentence in said, said
    told = _json(place, *source, code=7)
    assert told["error"]["code"] == "ERR_RECONCILE_UPDATE"
    assert place.stands() == before

    # The checks of the next one are red. That is a check that has failed, not a wish that is wrong.
    repo.commit({TEXT: text()}, "Όπως ήταν")
    place.releases("v3", {}, RED)
    before = place.stands()
    code, said = typed(bench, *source, language=ENGLISH)
    assert (code, "test_a.py::test_δύο" in said) == (1, True), said
    code, said = typed(bench, *source)
    assert (code, "Η νέα έκδοση δεν πέρασε το βήμα «check»" in said) == (1, True), said
    assert place.stands() == before


def test_only_a_person_keeps_their_own_version_of_a_protected_file(place: Place) -> None:
    bench, repo = place.bench, place.repo
    was = (repo.root / GUARD).read_text(encoding="utf-8")
    repo.commit({GUARD: was + "// δικό μου\n"}, "Ο φρουρός μου")
    place.releases("v2", {TEXT: text(_1="νέα πρώτη")})
    source = ("overlay", "update", "--yes", "--from", str(place.public.root))
    before = place.stands()
    code, said = typed(bench, *source)
    assert code == 4, said
    for sentence in (GUARD, "Ο φρουρός μου", "--keep-own-ring0"):
        assert sentence in said, said
    # The word of a script is not enough, and neither is a no.
    keeps = (*source, "--keep-own-ring0")
    code, said = typed(bench, *keeps)
    assert (code, "Το --yes δεν αρκεί" in said) == (3, True), said
    asks = "Να μείνει η δική σου εκδοχή στα προστατευμένα αρχεία;"
    code, said = at_terminal(bench, keeps, (asks, "όχι"))
    assert (code, place.stands() == before) == (3, True), said
    code, said = at_terminal(bench, keeps, (asks, "ναι"))
    assert (code, "κανείς άλλος δεν έχει δει" in said.split(asks)[0]) == (0, True), said
    assert (repo.root / GUARD).read_text(encoding="utf-8") == was + "// δικό μου\n"
    assert (repo.root / TEXT).read_text("utf-8") == text(_1="νέα πρώτη")


def _json(place: Place, *words: str, code: int) -> Json:
    done = ran(place.bench, *words, "--json", language=GREEK)
    assert done.returncode == code, done.stderr
    said: Json = json.loads(done.stdout)
    return said
