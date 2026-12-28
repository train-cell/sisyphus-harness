"""The cells of an Excel file: a line for each row that has something in it, with its number, and
each cell with its letter. A formula stands beside the number that Excel has worked out last."""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Full, Lines
from harness_documents.package import Package

MAIN: Final = "xl/workbook.xml"
# Forms of a date that Excel knows by a number alone, and the ones of a time.
_DATES: Final = frozenset({14, 15, 16, 17, 22, *range(27, 37), *range(50, 59)})
_TIMES: Final = frozenset({18, 19, 20, 21, 45, 46, 47})
_QUOTED: Final = re.compile(r'"[^"]*"|\\.|\[[^\]]*\]|_.|\*.')
_FIRST_DAY: Final = datetime(1899, 12, 30)
_FIRST_DAY_OF_1904: Final = datetime(1904, 1, 1)
_LAST_DAY: Final = 2_958_466
_NUMBER: Final = re.compile(r"[0-9]{1,20}(?:\.[0-9]{1,40})?(?:[Ee][+-]?[0-9]{1,3})?")
_HIDDEN: Final = {"hidden": " (hidden)", "veryHidden": " (hidden, and Excel does not list it)"}


def read(package: Package, lines: Lines) -> None:
    book = package.xml(MAIN)
    links = package.links(MAIN)
    about = book.find("workbookPr")
    is_1904 = about is not None and about.get("date1904") in ("1", "true")
    cells = _Cells(_texts(package), _forms(package), is_1904)
    for sheet in book.iter("sheet"):
        path = links.get(sheet.get("relationships:id", ""))
        name = sheet.get("name", "")
        lines.title(f'sheet "{name}"{_HIDDEN.get(sheet.get("state", ""), "")}')
        if path is None or path not in package.names:
            lines.add("[its cells are not in the file]")
        elif "worksheets/" in path:
            package.xml(path, {"row": _rows(cells, lines)})
        else:
            lines.add("[a chart or a dialog, without cells]")


def _rows(cells: _Cells, lines: Lines) -> Callable[[Element], None]:
    last = 0

    def row(element: Element) -> None:
        nonlocal last
        given = element.get("r", "")
        last = int(given) if given.isdecimal() and len(given) < 9 else last + 1
        said = [text for text in map(cells.of, element.iter("c")) if text]
        if said:
            hidden = " (hidden)" if element.get("hidden") in ("1", "true") else ""
            lines.add(f"row {last}{hidden}: {' | '.join(said)}")

    return row


def _texts(package: Package) -> list[str]:
    """Excel keeps each text once, and a cell has its number."""
    name = "xl/sharedStrings.xml"
    found: list[str] = []
    room = Lines()

    def text(element: Element) -> None:
        found.append(_said(element))
        room.add(found[-1])

    if name in package.names:
        try:
            package.xml(name, {"si": text})
        except Full:
            # More texts than can be shown. A cell with one of the others says so.
            return found
    return found


def _said(element: Element) -> str:
    """The text without the signs above it that say how it is spoken."""
    parts = [element.find("t"), *(run.find("t") for run in element.iter("r"))]
    return "".join(part.text or "" for part in parts if part is not None)


def _forms(package: Package) -> list[str]:
    """For each style of a cell whether its number is a date, a time or neither."""
    styles = package.optional("xl/styles.xml")
    if styles is None:
        return []
    own = {
        one.get("numFmtId", ""): _kind(one.get("formatCode", "")) for one in styles.iter("numFmt")
    }
    used = styles.find("cellXfs")
    return [_form(one.get("numFmtId", "0"), own) for one in ([] if used is None else used)]


def _form(number: str, own: dict[str, str]) -> str:
    if number in own:
        return own[number]
    known = int(number) if number.isdecimal() and len(number) < 9 else 0
    return "date" if known in _DATES else "time" if known in _TIMES else ""


def _kind(code: str) -> str:
    plain = _QUOTED.sub("", code).casefold()
    if re.search(r"[yd]", plain):
        return "date"
    return "time" if re.search(r"[hs]", plain) else ""


class _Cells:
    def __init__(self, texts: list[str], forms: list[str], is_1904: bool) -> None:
        self._texts = texts
        self._forms = forms
        self._first = _FIRST_DAY_OF_1904 if is_1904 else _FIRST_DAY

    def of(self, cell: Element) -> str:
        value, formula = cell.find("v"), cell.find("f")
        text = "" if value is None else value.text or ""
        kind = cell.get("t", "n")
        if kind == "s":
            text = self._shared(text)
        elif kind == "inlineStr":
            inner = cell.find("is")
            text = "" if inner is None else _said(inner)
        elif kind == "b":
            text = "TRUE" if text == "1" else "FALSE"
        elif kind == "n":
            text = self._number(text, cell.get("s", ""))
        text = " ".join(text.split())
        # The other cells of a shared formula have an empty one.
        if formula is not None and formula.text:
            text = f"={' '.join(formula.text.split())} -> {text or 'not worked out'}"
        column = cell.get("r", "").rstrip("0123456789")
        return f"{column} {text}".strip() if text else ""

    def _shared(self, number: str) -> str:
        if not number.isdecimal() or len(number) > 9:
            return "[a text that is not there]"
        at = int(number)
        return self._texts[at] if at < len(self._texts) else "[a text that is not shown]"

    def _number(self, text: str, style: str) -> str:
        at = int(style) if style.isdecimal() and len(style) < 9 else 0
        form = self._forms[at] if at < len(self._forms) else ""
        if not form:
            return text
        # What is no number, and what is no day of Excel, is shown as it is.
        number = float(text) if _NUMBER.fullmatch(text) else -1.0
        if not 0 <= number < _LAST_DAY:
            return text
        moment = self._first + timedelta(seconds=round(number * 86_400))
        if form == "time" and number < 1:
            return moment.strftime("%H:%M:%S")
        return moment.isoformat(" ") if number % 1 else moment.date().isoformat()
