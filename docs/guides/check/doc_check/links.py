"""Links inside the repository and their anchors.

A link to a file or a folder must reach something that exists inside the repository. An anchor
(`#name`) must match a heading of the page it points to. Addresses of other places are not read:
the check never goes on the network.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from urllib.parse import unquote

from doc_check.blocks import CLOSE, OPEN
from doc_check.model import Problem

LINK = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
HTML_LINK = re.compile(r"<(?:a|img)\b[^>]*?\b(?:href|src)=\"([^\"]+)\"")
INLINE_CODE = re.compile(r"`[^`]*`")
HEADING = re.compile(r"^#{1,6}\s+(.*?)\s*#*\s*$")
HTML_ANCHOR = re.compile(r"<a\s+(?:name|id)=\"([^\"]+)\"")
SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


def _outside_code(text: str) -> list[tuple[int, str]]:
    """The lines of a page with their numbers, without the lines inside a code block."""
    kept: list[tuple[int, str]] = []
    inside = False
    for number, line in enumerate(text.split("\n"), start=1):
        if not inside and OPEN.match(line):
            inside = True
            continue
        if inside:
            inside = CLOSE.match(line) is None
            continue
        kept.append((number, INLINE_CODE.sub("", line)))
    return kept


def _slug(heading: str) -> str:
    """A heading as GitHub makes its anchor: its link texts only, lower case, no marks, dashes."""
    plain = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", heading.replace("`", ""))
    return re.sub(r"[^\w\- ]", "", plain.strip().lower()).replace(" ", "-")


def anchors(text: str) -> set[str]:
    """The anchors that a page offers: its headings the way GitHub makes them, and HTML names."""
    found: set[str] = set()
    counts: dict[str, int] = {}
    for _, line in _outside_code(text):
        heading = HEADING.match(line)
        if heading is None:
            found.update(HTML_ANCHOR.findall(line))
            continue
        slug = _slug(heading.group(1))
        number = counts.get(slug, 0)
        counts[slug] = number + 1
        found.add(slug if number == 0 else f"{slug}-{number}")
    return found


def links_in(text: str) -> list[tuple[int, str]]:
    """Every link target of a page with its line, inside the text but not in code.

    The words of a link may go on in the next line, so the lines are read as one text. The line of
    a link is the one with its target.
    """
    lines = _outside_code(text)
    whole = "\n".join(line for _, line in lines)
    places = sorted(
        (match.start(1), match.group(1))
        for pattern in (LINK, HTML_LINK)
        for match in pattern.finditer(whole)
    )
    return [(lines[whole.count("\n", 0, at)][0], target) for at, target in places]


def check_links(root: Path, path: str, text: str) -> list[Problem]:
    """The links of one page that do not lead to a file, a folder or an anchor."""
    problems: list[Problem] = []
    own = anchors(text)
    root = root.resolve()
    for number, target in links_in(text):
        if SCHEME.match(target) or target.startswith("//"):
            continue
        file_part, _, fragment = unquote(target).partition("#")
        if file_part == "":
            if fragment and fragment not in own:
                problems.append(Problem(path, number, f"no anchor #{fragment} on this page"))
            continue
        resolved = Path(os.path.normpath((root / path).parent / file_part))
        if not resolved.is_relative_to(root):
            problems.append(Problem(path, number, f"link goes outside the repository: {target}"))
            continue
        if not resolved.exists():
            problems.append(Problem(path, number, f"file does not exist: {file_part}"))
            continue
        if fragment and resolved.is_file() and resolved.suffix == ".md":
            target_text = resolved.read_text(encoding="utf-8")
            if fragment not in anchors(target_text):
                problems.append(Problem(path, number, f"no anchor #{fragment} in {file_part}"))
    return problems
