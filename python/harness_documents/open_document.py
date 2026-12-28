"""The text of an OpenDocument file: a letter, a table or slides of LibreOffice."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Lines
from harness_documents.package import Package

MAIN: Final = "content.xml"
_MOST_SPACES: Final = 100


def read(package: Package, lines: Lines) -> None:
    root = package.xml(MAIN)
    body = root.find("body")
    _call_by_name(root, package.optional("styles.xml"))
    hidden = _hidden_tables(root)
    for part in [] if body is None else body:
        slides = 0
        for block in part:
            if block.tag == "page":
                slides += 1
                lines.title(f"slide {slides}")
                _blocks(block, lines, hidden)
            elif block.tag == "table" and part.tag == "spreadsheet":
                _sheet(block, lines, hidden)
            else:
                _block(block, lines, hidden)


def _call_by_name(root: Element, shared: Element | None) -> None:
    """Letters that a style keeps from the eye get an element of their own around them, by which
    `_pieces` knows them."""
    looks: dict[str, str] = {}
    for part in (shared, root):
        for style in [] if part is None else part.iter("style"):
            for about in style.iter("text-properties"):
                look = _look(about)
                if look:
                    looks[style.get("style:name", "")] = look
    for one in list(root.iter()) if looks else []:
        look = looks.get(one.get("text:style-name", ""), "")
        if look and one.tag in ("span", "p", "h"):
            around = Element("kept-from-the-eye", {"how": look})
            around.text, one.text = one.text, None
            around.extend(list(one))
            del one[:]
            one.append(around)


def _look(about: Element) -> str:
    if about.get("text:display") == "none":
        return "hidden"
    return "white" if about.get("xsl-fo-compatible:color", "").lower() == "#ffffff" else ""


def _hidden_tables(root: Element) -> set[str]:
    return {
        style.get("style:name", "")
        for style in root.iter("style")
        for about in style.iter("table-properties")
        if about.get("table:display") == "false"
    }


def _blocks(element: Element, lines: Lines, hidden: set[str]) -> None:
    for block in element:
        _block(block, lines, hidden)


def _block(block: Element, lines: Lines, hidden: set[str]) -> None:
    if block.tag in ("p", "h"):
        text = _words(block)
        if text.strip():
            given = block.get("text:outline-level", "1")
            level = min(int(given), 6) if given.isdecimal() and len(given) < 4 else 1
            lines.add(f"{'#' * max(level, 1)} {text}" if block.tag == "h" else text)
    elif block.tag == "list-item":
        inner = Lines()
        _blocks(block, inner, hidden)
        for line in filter(None, inner.text.splitlines()):
            lines.add(line if line.startswith("- ") else f"- {line}")
    elif block.tag == "table":
        for row in block.iter("table-row"):
            cells = [" ".join(_words(cell).split()) for cell, _ in _cells(row)]
            lines.add(f"| {' | '.join(cells)} |")
    elif block.tag == "tracked-changes":
        for one in block.iter("deletion"):
            taken = " ".join(_words(one).split())
            if taken:
                lines.add(f"[deleted: {taken}]")
    elif block.tag == "notes":
        inner = Lines()
        _blocks(block, inner, hidden)
        for line in filter(None, inner.text.splitlines()):
            lines.add(f"notes: {line}")
    elif block.tag == "image":
        lines.add("[picture]")
    elif block.tag not in ("sequence-decls", "forms", "page-thumbnail"):
        _blocks(block, lines, hidden)


def _sheet(sheet: Element, lines: Lines, hidden: set[str]) -> None:
    state = " (hidden)" if sheet.get("table:style-name", "") in hidden else ""
    lines.title(f'sheet "{sheet.get("table:name", "")}"{state}')
    number = 1
    for row in sheet.iter("table-row"):
        said: list[str] = []
        column = 1
        for cell, times in _cells(row):
            text = " ".join(_words(cell).split())
            formula = cell.get("table:formula", "").partition(":")[2]
            if formula:
                text = f"{formula} -> {text or 'not worked out'}"
            if text:
                said.append(f"{_letter(column)} {text}" + (f" (x{times})" if times > 1 else ""))
            column += times
        # A thousand equal rows are one row in the file, and so are the empty ones up to the last.
        times = _times(row, "table:number-rows-repeated")
        if said:
            hides = " (hidden)" if row.get("table:visibility") in ("collapse", "filter") else ""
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


def _letter(column: int) -> str:
    name = ""
    while column > 0:
        column, rest = divmod(column - 1, 26)
        name = chr(65 + rest) + name
    return name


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
            yield f"[comment: {' '.join(_words(one).split())}]"
        elif one.tag == "hidden-text":
            yield f"[hidden: {one.get('text:string-value', '') or _words(one)}]"
        elif one.tag == "kept-from-the-eye":
            text = _words(one)
            yield f"[{one.get('how')}: {text}]" if text.strip() else text
        elif one.tag == "p":
            yield f"{_words(one)} "
        elif one.tag == "image":
            yield "[picture]"
        else:
            yield _words(one)
        yield one.tail or ""
