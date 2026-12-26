"""The ability guide states the numbers of policy/ability.json, in English and in Greek.

A level is a number too (0, 1 and 2), and so is the suite version (2). Every other number of the
guide must be a number of the policy, and every number of the policy must be in the guide. The
Greek guide has the same numbers as the English one, where a Greek decimal comma (0,5) counts as
the same number as 0.5.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from doc_check.blocks import find_blocks
from doc_check.commands import check_help
from doc_check.home import new_home, remove_home

ROOT = Path(__file__).resolve().parents[4]
POLICY = ROOT / "policy" / "ability.json"
ENGLISH = ROOT / "docs" / "guides" / "ABILITY.md"
GREEK = ROOT / "docs" / "guides" / "ABILITY.el.md"
LEVELS = {0.0, 1.0, 2.0}
NUMBER = re.compile(r"(?<![\w.,])\d+(?:[.,]\d+)?(?![\w.,]\d)")
FENCE = re.compile(r"^```.*?^```\s*$", re.DOTALL | re.MULTILINE)
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)


def numbers_of(text: str) -> set[float]:
    """The numbers of the prose: no code block and no comment, decimal comma and point alike."""
    prose = COMMENT.sub("", FENCE.sub("", text))
    return {float(match.replace(",", ".")) for match in NUMBER.findall(prose)}


def policy_numbers() -> set[float]:
    policy = json.loads(POLICY.read_text(encoding="utf-8"))
    values = [
        float(policy["suite"]["version"]),
        policy["min_attempts"],
        policy["least_bound"],
        policy["unreported_version_days"],
        policy["counted_days"],
        policy["small_size"]["files"],
        policy["small_size"]["lines"],
        policy["in_a_row"]["model"],
        policy["in_a_row"]["all"],
        policy["daily"]["level_1"],
        policy["daily"]["level_2"],
    ]
    return {float(value) for value in values}


def test_the_english_guide_has_no_number_that_the_policy_does_not_have():
    found = numbers_of(ENGLISH.read_text(encoding="utf-8"))

    assert found - policy_numbers() - LEVELS == set()


def test_the_english_guide_has_every_number_of_the_policy():
    found = numbers_of(ENGLISH.read_text(encoding="utf-8"))

    assert policy_numbers() - found == set()


def test_the_greek_guide_has_the_same_numbers_as_the_english_one():
    english = numbers_of(ENGLISH.read_text(encoding="utf-8"))
    greek = numbers_of(GREEK.read_text(encoding="utf-8"))

    assert greek == english


def test_every_command_line_of_the_ability_guides_is_in_the_real_help():
    """A characterization test: the runner's command check, over the two guides, on the real CLI."""
    program = ["node", str(ROOT / "packages" / "cli" / "src" / "bin.ts")]
    home = new_home(ROOT / ".cache" / "check")
    problems: list[str] = []
    try:
        for path in (ENGLISH, GREEK):
            blocks, _ = find_blocks(str(path), path.read_text(encoding="utf-8"))
            problems += [
                problem
                for block in blocks
                if block.kind == "help"
                for problem in check_help(block.body, program, home)
            ]
    finally:
        remove_home(home)
    assert problems == []
