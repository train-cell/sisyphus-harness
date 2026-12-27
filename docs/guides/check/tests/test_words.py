"""A text for people names no part of the build, and says a missing thing in words (R76).

The build of this program had numbered parts (M0.1 to M8.6), numbered decisions (D1 and on) and one
branch for each part. Whoever only uses the program, or writes a plugin for it, does not know them.
So a guide says what is missing, and not which part of a plan would bring it.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
GUIDES = ROOT / "docs" / "guides"
# These two are about the build itself: how it is done with agents, and how a person reads Ring 0
# before the seal. They name its parts because their readers look them up there.
ABOUT_THE_BUILD = {"BUILD-AGENTS.md", "RING0-REVIEW.md"}
BUILD_WORDS = [
    (re.compile(r"\bM\d\.\d+(?:-R\d+)?\b"), "a part of the build"),
    (re.compile(r"\bmilestone M\d\b|\bgate M\d\b", re.IGNORECASE), "a stage of the build"),
    (re.compile(r"\bD\d{1,3}\b(?!\])"), "a decision by its number, without a link"),
    (re.compile(r"\b(?:this|the|own) branch yet\b|\bon this branch\b|αυτόν τον κλάδο"), "a branch"),
    (re.compile(r"\bno card has\b|\| Card \|"), "a card of the plan"),
]
# Behind a link to the evidence ledger the name of a row is no riddle: the reader finds it there.
ROW = re.compile(
    r"(?<=\]\(docs/EVIDENCE-LEDGER\.md\), )(?:row|γραμμή) (?:gate-)?M\d(?:\.\d+)?(?= \|)"
)
NOT_TEXT = re.compile(r"```.*?```|<!--.*?-->|`[^`\n]*`|(?<=\])\([^)\n]*\)", re.DOTALL)


def for_people() -> list[Path]:
    root = [ROOT / name for name in ("README.md", "README.el.md", "ARCHITECTURE.md")]
    root += [ROOT / name for name in ("CONTRIBUTING.md", "GOVERNANCE.md", "SECURITY.md")]
    guides = [path for path in GUIDES.glob("*.md") if path.name not in ABOUT_THE_BUILD]
    return [path for path in root if path.exists()] + sorted(guides)


def build_words(name: str, text: str) -> list[str]:
    """Each word of the build in the text, with its line. Code and links are left out."""
    shown = ROW.sub(lambda match: " " * len(match.group()), text)
    shown = NOT_TEXT.sub(lambda match: re.sub(r"[^\n]", " ", match.group()), shown)
    return [
        f"{name}:{shown.count(chr(10), 0, match.start()) + 1}: {match.group()!r} is {what}"
        for pattern, what in BUILD_WORDS
        for match in pattern.finditer(shown)
    ]


@pytest.mark.parametrize("path", for_people(), ids=lambda path: path.name)
def test_a_text_for_people_names_no_part_of_the_build(path: Path) -> None:
    assert build_words(path.name, path.read_text(encoding="utf-8")) == []


def test_a_word_of_the_build_is_seen_and_code_is_left_alone() -> None:
    text = "Built in M1.9 (D45).\n\n`M1.9` and [why](../DECISIONS.md#D45)\n\nNot on this branch.\n"

    found = build_words("X.md", text)

    assert found == [
        "X.md:1: 'M1.9' is a part of the build",
        "X.md:1: 'D45' is a decision by its number, without a link",
        "X.md:5: 'on this branch' is a branch",
    ]


def test_only_a_row_behind_its_ledger_may_have_the_name_of_a_part() -> None:
    link = "[ledger](docs/EVIDENCE-LEDGER.md)"

    assert build_words("X.md", f"| 5 passed | {link}, row M8.2 |\n") == []
    assert build_words("X.md", f"| 5 passed | {link}, γραμμή gate-M4 |\n") == []
    assert len(build_words("X.md", "| 5 passed | row M8.2 |\n")) == 1
    assert len(build_words("X.md", f"{link}, built in M8.2 |\n")) == 1
