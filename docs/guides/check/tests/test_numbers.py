"""Every number in a guide has a source, or a line in numbers.toml says how it was made (R65, plan
§16.4).

A number in prose is sourced when its paragraph links to a file of the repository, names a
backticked path of one, or refers to the plan (`plan §`, docs/PLAN.md). A number in a list item or
a table row is sourced by its reason: at least four words in the same line. Numbers in code, in
inline code, in URLs, in headings and in HTML comments are not judged, and neither are ISO dates,
labels such as "Ring 1" or "level 2" (also in Greek).

A number that has none of these must be listed in docs/guides/check/numbers.toml: an entry names
its guide, its heading, the numbers it covers, whether each was measured or calculated, how, and
the stored file (or "no stored file"). A number decided by the code or the policy is not listed:
it links to that file in the same paragraph. An entry whose heading does not exist, whose number
is not in the heading, or that no number uses, is an error too.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[4]
GUIDES = ROOT / "docs" / "guides"
LIST = GUIDES / "check" / "numbers.toml"
NUMBER = re.compile(r"(?<![\w.`/-])\d+(?:[.,]\d+)?(?![\w`/])")
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
NAME = re.compile(
    r"(?:\b(?:Ring|ring|level|Level|step|Step|part|Part)\s\d+\b|(?:επίπεδο|Δακτύλιος)\s\d+)"
)
FENCE = re.compile(r"^ {0,3}```.*?^ {0,3}```\s*$", re.DOTALL | re.MULTILINE)
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
INLINE_CODE = re.compile(r"`[^`\n]*`")
LINK = re.compile(r"\]\(([^)\s]+)\)")
URL = re.compile(r"https?://\S+")
BACKTICKED_PATH = re.compile(r"`([^`\s]+)`")
WORD = re.compile(r"[^\W\d_]{2,}")
LIST_OR_ROW = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+|^\s*\|")
HEADING = re.compile(r"^\s*(#{1,6})\s+(.*?)\s*$")
PLAN_REFERENCE = "plan §"


def _source_exists(target: str, document: Path) -> bool:
    cleaned = target.split("#", 1)[0].strip()
    if not cleaned or "://" in cleaned or cleaned.startswith("mailto:"):
        return False
    return (document.parent / cleaned).exists() or (ROOT / cleaned).exists()


def has_source(paragraph: str, document: Path) -> bool:
    """A link to a file of the repository, a backticked path of one, or a reference to the plan."""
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


LIST_START = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s")


def paragraphs(lines: list[str]) -> list[tuple[int, list[str]]]:
    """Blocks of lines: a paragraph, a table, or one list item. An item is no source of another."""
    groups: list[tuple[int, list[str]]] = []
    current: list[str] = []
    start = 0
    for index, line in enumerate(lines):
        if not line.strip():
            if current:
                groups.append((start, current))
            current = []
            continue
        if current and LIST_START.match(line):
            groups.append((start, current))
            current = []
        if not current:
            start = index
        current.append(line)
    if current:
        groups.append((start, current))
    return groups


def headings_by_line(lines: list[str]) -> list[str]:
    """The heading that each line belongs to ("" before the first heading)."""
    current = ""
    out: list[str] = []
    for line in lines:
        match = HEADING.match(line)
        if match and not line.lstrip().startswith("<!--"):
            current = match.group(2)
        out.append(current)
    return out


def numbers_without_source(path: Path) -> list[tuple[int, str, str, str]]:
    """Numbers of one file that have no source and no reason: (line, number, heading, line text)."""
    text = path.read_text(encoding="utf-8")
    lines = text.split("\n")
    hidden = hidden_lines(text)
    under = headings_by_line(lines)
    found: list[tuple[int, str, str, str]] = []
    for first, block in paragraphs(lines):
        sourced = has_source("\n".join(block), path)
        for offset, line in enumerate(block):
            index = first + offset
            if sourced or index in hidden or HEADING.match(line):
                continue
            prose = URL.sub("", INLINE_CODE.sub("", line))
            if LIST_OR_ROW.match(line) and len(WORD.findall(prose)) >= 4:
                continue
            prose = NAME.sub("", DATE.sub("", prose))
            for number in NUMBER.findall(prose):
                found.append((index + 1, number, under[index], line.strip()))
    return found


def guide_files() -> list[Path]:
    return sorted(GUIDES.glob("*.md"))


def entries() -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = tomllib.loads(LIST.read_text("utf-8")).get("entry", [])
    return found


def covered() -> set[tuple[str, str, str]]:
    return {(e["guide"], e["heading"], n) for e in entries() for n in e.get("numbers", [])}


def test_every_number_has_a_source_or_a_listed_way_it_was_made() -> None:
    have = covered()
    unlisted = []
    for path in guide_files():
        for line, number, heading, text in numbers_without_source(path):
            if (path.name, heading, number) not in have:
                unlisted.append(f"{path.name}:{line}: {number} under {heading!r}: {text[:80]!r}")
    assert unlisted == [], "\n".join(unlisted[:80]) + f"\n({len(unlisted)} numbers in all)"


def test_each_entry_names_a_real_heading_and_says_how_the_number_was_made() -> None:
    problems = []
    for e in entries():
        path = GUIDES / e["guide"]
        if not path.exists():
            problems.append(f"no guide {e['guide']}")
            continue
        headings = {
            h.group(2)
            for h in map(HEADING.match, path.read_text(encoding="utf-8").split("\n"))
            if h
        }
        if e["heading"] not in headings:
            problems.append(f"{e['guide']}: no heading {e['heading']!r}")
        if e.get("kind") not in {"measured", "calculated"}:
            problems.append(f"{e['guide']} {e['heading']!r}: kind must be measured or calculated")
        if not e.get("numbers"):
            problems.append(f"{e['guide']} {e['heading']!r}: numbers is empty")
        if not e.get("how", "").strip():
            problems.append(f"{e['guide']} {e['heading']!r}: how is empty")
        stored = e.get("stored", "")
        if stored != "no stored file" and not (ROOT / stored).exists():
            problems.append(f"{e['guide']} {e['heading']!r}: stored is a path or 'no stored file'")
    assert problems == [], "\n".join(problems)


def test_an_entry_is_used_by_a_number() -> None:
    used = set()
    for path in guide_files():
        for _, number, heading, _ in numbers_without_source(path):
            used.add((path.name, heading, number))
    unused = sorted(k for k in covered() if k not in used)
    assert unused == [], "entries that no number uses: " + "; ".join(
        f"{g} {h!r} {n}" for g, h, n in unused
    )


def test_a_link_to_a_file_of_the_repository_is_a_source() -> None:
    document = GUIDES / "CLI.md"
    assert has_source("The limit is 5 in [the policy](../../policy/ability.json).", document)
    assert has_source("The limit is 5 in `policy/ability.json`.", document)
    assert not has_source("The limit is 5, as the owner chose.", document)


def test_a_number_in_a_long_list_item_has_its_reason(tmp_path: Path) -> None:
    probe = tmp_path / "probe.md"
    probe.write_text(
        "# Head\n\n- **Port 7420.** The page listens on this port for the local browser.\n",
        encoding="utf-8",
    )
    assert numbers_without_source(probe) == []


def test_a_bare_number_in_prose_needs_its_entry(tmp_path: Path) -> None:
    probe = tmp_path / "probe.md"
    probe.write_text("# Head\n\nThe page keeps 30 days of runs.\n", encoding="utf-8")
    assert [(number, heading) for _, number, heading, _ in numbers_without_source(probe)] == [
        ("30", "Head")
    ]
