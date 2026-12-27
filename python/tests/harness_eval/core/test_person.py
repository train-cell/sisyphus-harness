"""Nothing that the judge says names the person at this computer. The words here are invented ones,
and one test asks for those of this computer without ever writing one down."""

from __future__ import annotations

import getpass
import json
import subprocess
from pathlib import Path

import pytest
from harness_eval.core.finding import Finding
from harness_eval.core.known import Known
from harness_eval.core.person import SOMEBODY, hides, words_in, words_of_the_person
from tests.harness_protocol.client_support import REPO_ROOT

WORDS = {
    "/srv/people/m_perifani",
    "m_perifani",
    "Μαρία Περιφάνη",
    "Περιφάνη",
    "maria.p@example.com",
    "Marias-Mac.local",
    "Marias-Mac",
    "",
    "ab",
    "macbook-pro",
}


@pytest.mark.parametrize(
    ("said", "left"),
    [
        ("a file in /srv/people/m_perifani/notes/x.md", "a file in /(the person)/notes/x.md"),
        ("made by M_PERIFANI on marias-mac.local.", "made by (the person) on (the person)."),
        ("Μαρια ΠΕΡΙΦΑΝΗ wrote it", "(the person) wrote it"),
        ("the family Περιφάνη", "the family (the person)"),
        ("to maria.p@example.com, now", "to (the person), now"),
        # An accent that is a letter of its own, as macOS writes the names of files.
        ("/x/Μαρι\u0301α_Περιφα\u0301νη/y", "/x/(the person)/y"),
        ("m-perifani", "(the person)"),
        ("a macbook-pro says ab", "a macbook-pro says ab"),
        ("xm_perifanix is another word", "xm_perifanix is another word"),
        ("ά ǰ ΐ ﬃ İ stay as they are", "ά ǰ ΐ ﬃ İ stay as they are"),
    ],
)
def test_the_words_of_a_person_are_taken_out(said: str, left: str) -> None:
    assert hides(WORDS)(said) == left


def test_without_a_word_nothing_changes() -> None:
    assert hides(set())("a b") == "a b"


def test_every_name_of_the_person_is_one_of_the_words() -> None:
    names = {"Μαρία Περιφάνη", "Mary", "Lu Wu", ""}
    assert words_in("/srv/people/mari", "m_p", names, "mac7.local", "m.p@example.com") == {
        *("/srv/people/mari", "mari", "m_p", "mac7.local", "mac7", "m.p@example.com", "m.p"),
        # A short family name is a part of too many words.
        *(*names, "Περιφάνη"),
    }


def test_the_words_come_from_this_computer(tmp_path: Path) -> None:
    hide = hides(words_of_the_person(tmp_path))
    # Only whether they are gone. The words themselves are nobody's business.
    is_gone = [word not in hide(f"in {word}/x") for word in (str(Path.home()), getpass.getuser())]
    assert is_gone == [True, True]


def test_every_text_of_the_answer_goes_through_it() -> None:
    known = Known(1, {"m_perifani.test.ts"})
    line = "a.ts:1: 'm_perifani' -> ''"
    found = Finding("ab" * 20, not_judged={f"a::{line}"}, not_noticed=[line], known=known)
    found.add("new_tests", ["a.test.ts::knows m_perifani: says no"])
    said = found.answer(hides(WORDS))
    assert "perifani" not in str(said)
    assert said["checks"][0]["detail"] == f"a.test.ts::knows {SOMEBODY}: says no"


def test_the_program_that_the_kernel_starts_does_it_too(tmp_path: Path) -> None:
    """A file with the name of the person in it, which is none of this commit: the first check says
    so by its path, and nothing of the change is started."""
    me = getpass.getuser()
    path = f"docs/{me}.md"
    (tmp_path / "docs").mkdir()
    (tmp_path / path).write_text("x\n", encoding="utf-8")
    version = {"folder": str(tmp_path), "paths": [path]}
    question = {
        **{"kernel": str(tmp_path / "harness-kernel"), "scratch": str(tmp_path)},
        **{"limit_ms": 60_000, "old": version, "new": version},
    }
    judge = ["-I", "-S", "-B", "python/harness_eval/alone.py", "harness_eval.core"]
    done = subprocess.run(
        [str(REPO_ROOT / ".venv/bin/python"), *judge],
        input=json.dumps(question), capture_output=True, text=True, cwd=REPO_ROOT, check=True,
    )  # fmt: skip
    (check,) = json.loads(done.stdout)["checks"]
    assert check["code"] == "ERR_CORE_BASE_MOVED"
    assert check["detail"] == f"docs/{SOMEBODY}.md"
    is_said = me in done.stdout + done.stderr
    assert not is_said
