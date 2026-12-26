"""Every number in a guide has a source, or it stands in a short list with its reason (R65, plan §16.4).

A number in prose needs a link to a file of the repository in the same paragraph, or a path of a file of
the repository written in backticks there (a stored file or a file of the policy), or a reference to the
plan (`plan §`, docs/PLAN.md). A number in a list item or a table row needs its reason: at least four words
in the same line. Numbers in code, in inline code, in URLs, in headings and in HTML comments are not judged,
and neither are ISO dates, names such as "Ring 1" or "level 2" (also in Greek), which are labels, not amounts.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
GUIDES = ROOT / "docs" / "guides"
NUMBER = re.compile(r"(?<![\w.`/-])\d+(?:[.,]\d+)?(?![\w`/])")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
NAME = re.compile(r"(?:\b(?:Ring|ring|level|Level|step|Step|part|Part)\s\d+\b|(?:επίπεδο|Δακτύλιος)\s\d+)")
PLAN_REFERENCE = "plan §"
FENCE = re.compile(r"^ {0,3}```.*?^ {0,3}```\s*$", re.DOTALL | re.MULTILINE)
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
INLINE_CODE = re.compile(r"`[^`\n]*`")
LINK = re.compile(r"\]\(([^)\s]+)\)")
URL = re.compile(r"https?://\S+")
BACKTICKED_PATH = re.compile(r"`([^`\s]+)`")
WORD = re.compile(r"[^\W\d_]{2,}")
LIST_OR_ROW = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+|^\s*\|")
HEADING = re.compile(r"^\s*#{1,6}\s")


def _source_exists(target: str, document: Path) -> bool:
    cleaned = target.split("#", 1)[0].strip()
    if not cleaned or "://" in cleaned or cleaned.startswith("mailto:"):
        return False
    return (document.parent / cleaned).exists() or (ROOT / cleaned).exists()


def has_source(paragraph: str, document: Path) -> bool:
    """A link to a file of the repository, a backticked path of one, or a reference to the plan
    (docs/PLAN.md, a stored file) in the same paragraph."""
    if PLAN_REFERENCE in paragraph:
        return True
    if any(_source_exists(link, document) for link in LINK.findall(paragraph)):
        return True
    return any(
        "/" in code and (ROOT / code.split("#", 1)[0]).exists()
        for code in BACKTICKED_PATH.findall(paragraph)
    )


def hidden_lines(text: str) -> set[int]:
    """Lines (0-based) inside code blocks or HTML comments: their numbers are not judged."""
    hidden: set[int] = set()
    for pattern in (FENCE, COMMENT):
        for match in pattern.finditer(text):
            first = text.count("\n", 0, match.start())
            last = text.count("\n", 0, match.end())
            hidden.update(range(first, last + 1))
    return hidden


def paragraphs(lines: list[str]) -> list[tuple[int, list[str]]]:
    groups: list[tuple[int, list[str]]] = []
    current: list[str] = []
    start = 0
    for index, line in enumerate(lines):
        if not line.strip():
            if current:
                groups.append((start, current))
            current = []
            continue
        if not current:
            start = index
        current.append(line)
    if current:
        groups.append((start, current))
    return groups


def numbers_without_source(path: Path) -> list[tuple[int, str, str]]:
    """The numbers of one file that have neither a source nor a reason, as (line, number, line text)."""
    text = path.read_text(encoding="utf-8")
    lines = text.split("\n")
    hidden = hidden_lines(text)
    found: list[tuple[int, str, str]] = []
    for first, block in paragraphs(lines):
        sourced = has_source("\n".join(block), path)
        for offset, line in enumerate(block):
            index = first + offset
            if sourced or index in hidden or HEADING.match(line):
                continue
            prose = URL.sub("", INLINE_CODE.sub("", line))
            prose = NAME.sub("", DATE.sub("", prose))
            if LIST_OR_ROW.match(line) and len(WORD.findall(prose)) >= 4:
                continue
            for number in NUMBER.findall(prose):
                found.append((index + 1, number, line.strip()))
    return found


def guide_files() -> list[Path]:
    return sorted(GUIDES.glob("*.md"))


def test_every_number_of_a_guide_has_a_source_or_a_reason():
    problems = [
        f"{path.relative_to(ROOT)}:{line}: {number} in {text[:90]!r}"
        for path in guide_files()
        for line, number, text in numbers_without_source(path)
    ]
    assert problems == [], "\n".join(problems[:80]) + f"\n({len(problems)} numbers in all)"


def test_a_link_to_a_file_of_the_repository_is_a_source():
    document = GUIDES / "CLI.md"
    assert has_source("The limit is 5 in [the policy](../../policy/ability.json).", document)
    assert has_source("The limit is 5 in `policy/ability.json`.", document)
    assert not has_source("The limit is 5, as the owner chose.", document)


def test_a_number_in_a_long_list_item_has_its_reason(tmp_path):
    probe = tmp_path / "probe.md"
    probe.write_text("- **Port 7420.** The page listens on this port for the local browser.\n", encoding="utf-8")
    assert numbers_without_source(probe) == []


def test_a_bare_number_in_prose_is_a_problem(tmp_path):
    probe = tmp_path / "probe.md"
    probe.write_text("The page keeps 30 days of runs.\n", encoding="utf-8")
    assert [number for _, number, _ in numbers_without_source(probe)] == ["30"]
