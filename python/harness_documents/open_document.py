"""The text of an OpenDocument file: a letter, a table or slides of LibreOffice."""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.errors import broken
from harness_documents.lines import Lines, named
from harness_documents.looks import Look, inherited, is_white
from harness_documents.package import Package, nearest
from harness_documents.sheets import hidden_columns, letter

MAIN: Final = "content.xml"
_MANIFEST: Final = "META-INF/manifest.xml"
_MOST_SPACES: Final = 100
# Points. Nobody reads letters of two points.
_TINY: Final = 2.0
_POINTS: Final = re.compile(r"([0-9]{1,6}(?:\.[0-9]{1,6})?)pt")
_UNSEEN: Final = ("collapse", "filter")


def read(package: Package, main: str, lines: Lines) -> None:
    # A closed one says so there, and its own parts are signs without a sense.
    if _MANIFEST in package.names and b"encryption-data" in b"".join(package.pieces(_MANIFEST)):
        raise broken("it is closed with a password")
    root = package.xml(main)
    shared = package.optional("styles.xml")
    _call_by_name(root, shared)
    hidden = _hidden_tables(root)
    body = root.find("body")
    for part in [] if body is None else body:
        slides = 0
        for block in part:
            if block.tag == "page":
                slides += 1
                lines.title(f"slide {slides}")
                _blocks(block, lines)
            elif block.tag == "table" and part.tag == "spreadsheet":
                _sheet(block, lines, hidden)
            else:
                _block(block, lines)
        if part.tag == "text" and shared is not None:
            _around(shared, lines)


def _around(shared: Element, lines: Lines) -> None:
    for page in shared.iter("master-page"):
        for tag in ("header", "footer"):
            inner = Lines()
            for one in page.iter(tag):
                _blocks(one, inner)
            if not inner.is_empty:
                lines.title(f"{tag} of the pages")
                for line in filter(None, inner.text.splitlines()):
                    lines.add(line)


def _call_by_name(root: Element, shared: Element | None) -> None:
    """Letters that a style keeps from the eye get an element of their own around them, by which
    `_pieces` knows them."""
    own: dict[str, Look] = {}
    above: dict[str, str] = {}
    parts = [root] if shared is None else [shared, root]
    for style in (style for part in parts for style in part.iter("style")):
        name = style.get("style:name", "")
        own[name] = _look(style)
        above[name] = style.get("style:parent-style-name", "")
    looks = {name: look.word for name, look in inherited(own, above).items() if look.word}
    for one in [one for part in parts for one in part.iter()] if looks else []:
        look = looks.get(one.get("text:style-name", ""), "")
        if look and one.tag in ("span", "p", "h"):
            around = Element("kept-from-the-eye", {"how": look})
            around.text, one.text = one.text, None
            around.extend(list(one))
            del one[:]
            one.append(around)


def _look(style: Element) -> Look:
    found = Look()
    for about in style.iter("text-properties"):
        display = about.get("text:display")
        size = _POINTS.fullmatch(about.get("xsl-fo-compatible:font-size", ""))
        found = Look(
            None if display is None else display == "none",
            is_white(about.get("xsl-fo-compatible:color", "")),
            None if size is None else float(size[1]) <= _TINY,
        ).over(found)
    return found


def _hidden_tables(root: Element) -> set[str]:
    return {
        style.get("style:name", "")
        for style in root.iter("style")
        for about in style.iter("table-properties")
        if about.get("table:display") == "false"
    }


def _blocks(element: Iterable[Element], lines: Lines) -> None:
    for block in element:
        _block(block, lines)


def _block(block: Element, lines: Lines) -> None:
    if block.tag in ("p", "h"):
        text = _words(block)
        if text.strip():
            if any(_is_off(one) for one in block.iter("hidden-paragraph")):
                text = named("hidden", text)
            given = block.get("text:outline-level", "1")
            level = min(int(given), 6) if given.isdecimal() and len(given) < 4 else 1
            lines.add(f"{'#' * max(level, 1)} {text}" if block.tag == "h" else text)
    elif block.tag == "section" and _is_off(block):
        for line in _inside(block):
            lines.add(named("hidden", line))
    elif block.tag == "list-item":
        for line in _inside(block):
            lines.add(line if line.startswith("- ") else f"- {line}")
    elif block.tag == "table":
        for row in nearest(block, "table-row"):
            cells = [" ".join(_words(cell).split()) for cell, _ in _cells(row)]
            lines.add(f"| {' | '.join(cells)} |")
    elif block.tag == "tracked-changes":
        for one in block.iter("deletion"):
            taken = " ".join(_words(one).split())
            if taken:
                lines.add(named("deleted", taken))
    elif block.tag == "notes":
        for line in _inside(block):
            lines.add(f"notes: {line}")
    elif block.tag == "image":
        lines.add("[picture]")
    elif block.tag not in ("sequence-decls", "forms", "page-thumbnail"):
        _blocks(block, lines)


def _inside(block: Element) -> Iterator[str]:
    inner = Lines()
    _blocks(block, inner)
    return filter(None, inner.text.splitlines())


def _is_off(element: Element) -> bool:
    return element.get("text:display") == "none" or element.get("text:is-hidden") == "true"


def _sheet(sheet: Element, lines: Lines, hidden: set[str]) -> None:
    state = " (hidden)" if sheet.get("table:style-name", "") in hidden else ""
    lines.title(f'sheet "{sheet.get("table:name", "")}"{state}')
    at = 1
    for column in sheet.iter("table-column"):
        times = _times(column, "table:number-columns-repeated")
        if column.get("table:visibility") in _UNSEEN:
            lines.add(hidden_columns(at, at + times - 1))
        at += times
    number = 1
    for row in nearest(sheet, "table-row"):
        said: list[str] = []
        at = 1
        for cell, times in _cells(row):
            text = " ".join(_words(cell).split())
            formula = cell.get("table:formula", "").partition(":")[2]
            if formula:
                text = f"{formula} -> {text or 'not worked out'}"
            if text:
                said.append(f"{letter(at)} {text}" + (f" (x{times})" if times > 1 else ""))
            at += times
        # A thousand equal rows are one row in the file, and so are the empty ones up to the last.
        times = _times(row, "table:number-rows-repeated")
        if said:
            hides = " (hidden)" if row.get("table:visibility") in _UNSEEN else ""
            place = f"row {number}" if times == 1 else f"rows {number}-{number + times - 1}"
            lines.add(f"{place}{hides}: {' | '.join(said)}")
        number += times


def _cells(row: Element) -> Iterator[tuple[Element, int]]:
    for one in row:
        if one.tag in ("table-cell", "covered-table-cell"):
            yield one, _times(one, "table:number-columns-repeated")


def _times(element: Element, name: str) -> int:
    given = element.get(name, "1")
    return max(1, int(given)) if given.isdecimal() and len(given) < 9 else 1


def _words(element: Element) -> str:
    return "".join(_pieces(element))


def _pieces(element: Element) -> Iterator[str]:
    yield element.text or ""
    for one in element:
        if one.tag == "s":
            given = one.get("text:c", "1")
            yield " " * min(int(given) if given.isdecimal() and len(given) < 9 else 1, _MOST_SPACES)
        elif one.tag in ("tab", "line-break"):
            yield " "
        elif one.tag == "annotation":
            yield named("comment", " ".join(_words(one).split()))
        elif one.tag == "note":
            # Its number stands right behind a word, where it would look like a part of it.
            body = one.find("note-body")
            yield named("note", "" if body is None else " ".join(_words(body).split()))
        elif one.tag == "hidden-text":
            yield named("hidden", one.get("text:string-value", "") or _words(one))
        elif one.tag == "kept-from-the-eye":
            text = _words(one)
            yield named(one.get("how", ""), text) if text.strip() else text
        elif one.tag == "p":
            yield f"{_words(one)} "
        elif one.tag == "image":
            yield "[picture]"
        else:
            yield _words(one)
        yield one.tail or ""
