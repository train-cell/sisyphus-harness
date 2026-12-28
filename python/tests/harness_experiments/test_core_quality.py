"""The measure of the search in scenario B2, with the real search and a kernel of its own."""

from __future__ import annotations

from harness_experiments.core.quality import measured


def test_this_program_finds_notes_in_both_languages_and_shows_none_that_waits() -> None:
    found = measured()
    assert found["waiting"] >= 20
    for language in ("el", "en"):
        assert found[language]["questions"] >= 20
        assert found[language]["hit_at_5"] >= 0.9
        assert found[language]["leaks"] == 0
