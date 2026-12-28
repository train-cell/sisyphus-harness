"""Every number has a place that it comes from, and that place has the same number (plan §0.2, §0.3,
M8 build gate). A number that is only somewhere in the data has no source: nearly each small one
is."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest
from harness_experiments.final import sources
from harness_experiments.final.sources import wrong_numbers
from harness_experiments.kernel import ROOT

FINAL = ROOT / "python/harness_experiments/final"
CODE = re.compile(r"`[^`\n]*`")
# These modules read, check or print for the owner, and write nothing on the page.
NOT_ON_THE_PAGE = ("__main__.py", "live.py", "registry.py", "sources.py")
# The numbers that are typed into the words of the package. Everything else on the page is put in by
# the code out of a stored file. Each one is a constant, and here is the reason.
TYPED = {
    ("page.py", "95% confidence"): "the bounds of §11.4 (ALPHA of the judge)",
    ("page.py", "below 1 the candidate needs less"): "what a ratio is",
    ("page.py", "bound below 1 and a gain"): "what a ratio is",
    ("speed.py", "slower than 95 of 100"): "what p95 means",
    ("live_rows.py", "3"): "the repetitions of the command, at least three (§11.4)",
    ("live_rows.py", "1"): "the seed of the command",
    ("targets.py", "at least 15% lower"): "the target of §1.2",
    ("targets.py", "at least 25% lower"): "the target of §1.2",
    ("targets.py", "at least 30% lower"): "the target of §1.2",
}


def _typed(path: Path) -> list[str]:
    """The words around each number in the texts of a module. Its comments are no texts."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    heads = {
        id(node.body[0].value)
        for node in ast.walk(tree)
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef))
        and node.body
        and isinstance(node.body[0], ast.Expr)
    }
    found = []
    for node in ast.walk(tree):
        if (
            not isinstance(node, ast.Constant)
            or not isinstance(node.value, str)
            or id(node) in heads
        ):
            continue
        text = sources.NAME.sub(" ", CODE.sub(" ", node.value))
        found += [
            text[max(0, match.start() - 30) : match.end() + 30]
            for match in sources.NUMBER.finditer(text)
        ]
    return found


def _is_listed(module: str, words: str) -> bool:
    return any(
        name == module and (phrase == words or (" " in phrase and phrase in words))
        for name, phrase in TYPED
    )


def test_a_number_in_the_words_of_the_package_is_a_listed_constant() -> None:
    texts = {
        path.name: _typed(path)
        for path in sorted(FINAL.glob("*.py"))
        if path.name not in NOT_ON_THE_PAGE
    }
    assert [
        f"{name}: {words}"
        for name, found in texts.items()
        for words in found
        if not _is_listed(name, words)
    ] == []
    left = [
        (name, phrase)
        for name, phrase in TYPED
        if not any(phrase == words or phrase in words for words in texts[name])
    ]
    assert left == [], "these lines of the list are about nothing"


def test_every_number_of_the_readme_has_its_source() -> None:
    assert wrong_numbers(ROOT) == []


def _changed(tree: Path, old: str, new: str) -> list[str]:
    path = tree / "README.md"
    text = path.read_text(encoding="utf-8")
    assert old in text, old
    path.write_text(text.replace(old, new, 1), encoding="utf-8")
    return wrong_numbers(tree)


@pytest.mark.parametrize(
    ("old", "new", "says"),
    [
        ("fewer than 125 pairs", "fewer than 25 pairs", "25, and the judge asks for 125"),
        ("about 19 hours", "about 9 hours", "9, and docs/guides/PROMOTION.md says 19"),
        ("15 or 21 pairs", "15 or 22 pairs", "22, and docs/EXPERIMENTS.md says"),
        ("Node 26", "Node 24", "24, and package.json says 26"),
        ("| 6 of 6 | passed |", "| 5 of 6 | passed |", "finished, and"),
        ("95 of 100 are", "99 of 100 are", "99 has no source"),
        ("## The road to", "It is 3 times faster.\n\n## The road to", "3 has no source"),
    ],
)
def test_a_wrong_number_in_the_readme_is_seen(tree: Path, old: str, new: str, says: str) -> None:
    """Each of them is small, and the check that was here before took it for a known one."""
    found = _changed(tree, old, new)
    assert any(says in line for line in found), found


@pytest.mark.parametrize(
    "row",
    [
        r"A permission check in the kernel \| (?P<n>[\d.]+) ms in the middle",
        r"A permission check in the kernel \| .*, (?P<n>[\d.]+) ms at p95",
        r"Terminal ready for input \| (?P<n>\d+) ms in the middle",
        r"Terminal ready for input \| .*, (?P<n>\d+) ms at p95",
        r"Its first screen with all answers: (?P<n>\d+) and",
        r"Its first screen with all answers: \d+ and (?P<n>\d+) ms",
        r"adds to a turn \| (?P<n>\d+) ms in the middle",
        r"adds to a turn \| .*, (?P<n>\d+) ms at p95",
        r"; \*\*(?P<n>\d+) allowed at p95",
    ],
)
def test_a_speed_that_was_not_measured_is_seen(tree: Path, row: str) -> None:
    """The speeds are measured again and again, so the test asks the page which ones it has."""
    path = tree / "README.md"
    text = path.read_text(encoding="utf-8")
    match = re.search(row, text)
    assert match is not None, row
    was = match["n"]
    path.write_text(f"{text[: match.start('n')]}7{was}{text[match.end('n') :]}", encoding="utf-8")
    found = wrong_numbers(tree)
    assert any(f"7{was}, and docs/SPEED.md says {was}" in line for line in found), found


def test_the_number_of_tests_comes_from_the_row_that_the_readme_names(tree: Path) -> None:
    text = (tree / "README.md").read_text(encoding="utf-8")
    match = re.search(r"\| ([\d,]+) passed \| .*row ((?:gate-)?M[\d.]+)", text)
    assert match is not None
    count = match.group(1)
    assert _changed(tree, f"{count} passed", f"{count[:-1]} passed")


def test_the_readme_may_know_less_than_the_traces_and_never_more(tree: Path) -> None:
    """A part lands first and the README is written after it. In between nothing is wrong."""
    (tree / "docs/trace/M8.6.md").write_text("# M8.6 · Made\n\nStatus: done\n", encoding="utf-8")
    assert wrong_numbers(tree) == []
    for path in (tree / "docs/trace").glob("M0.*.md"):
        path.unlink()
    assert any("6 finished, and 0 are" in line for line in wrong_numbers(tree))


def test_code_links_names_and_greek_words_are_no_numbers(tree: Path) -> None:
    text = "Δες το `x = 7`, το [μέρος 8](docs/9.md) και το M8.4 της §11.3 στις 2026-12-24."
    found = _changed(tree, "## The road to", f"{text}\n\n## The road to")
    assert [line.rsplit(": ", 1)[1] for line in found] == ["8 has no source"]
