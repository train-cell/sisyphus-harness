"""The cells of an Excel file: a line for each row that has something in it, with its number, and
each cell with its letter. A formula stands beside the number that Excel has worked out last."""

from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Full, Lines, named
from harness_documents.package import Each, Package, beside
from harness_documents.slides import drawn_elsewhere, shapes

# Forms of a date that Excel knows by a number alone, the ones of a time, the one that counts hours
# beyond a day, and those of percent.
_DATES: Final = frozenset({14, 15, 16, 17, 22, *range(27, 37), *range(50, 59)})
_TIMES: Final = frozenset({18, 19, 20, 21, 45, 47})
_SPAN: Final = 46
_PARTS_OF_A_HUNDRED: Final = frozenset({9, 10})
_HOURS: Final = re.compile(r"\[(?:h+|m+|s+)\]", re.IGNORECASE)
_QUOTED: Final = re.compile(r'"[^"]*"|\\.|\[[^\]]*\]|_.|\*.')
_FIRST_DAY: Final = datetime(1899, 12, 30)
_FIRST_DAY_OF_1904: Final = datetime(1904, 1, 1)
_LAST_DAY: Final = datetime(9999, 12, 31)
# Excel has a 29 February 1900, which never was, so every day before it lies one further.
_NO_DAY: Final = 60
_NUMBER: Final = re.compile(r"[0-9]{1,20}(?:\.[0-9]{1,40})?(?:[Ee][+-]?[0-9]{1,3})?")
_HIDDEN: Final = {"hidden": " (hidden)", "veryHidden": " (hidden, and Excel does not list it)"}
_YES: Final = ("1", "true")
_WITHOUT_CELLS: Final = ("chartsheet", "dialogsheet")


def read(package: Package, main: str, lines: Lines) -> None:
    folder = main.rpartition("/")[0]
    book = package.xml(main)
    links = package.links(main)
    about = book.find("workbookPr")
    is_1904 = about is not None and about.get("date1904") in _YES
    texts = _texts(package, beside(links, "sharedStrings", f"{folder}/sharedStrings.xml"))
    forms = _forms(package.optional(beside(links, "styles", f"{folder}/styles.xml")))
    cells = _Cells(texts, forms, is_1904)
    by_id = {link.own: link for link in links}
    for sheet in book.iter("sheet"):
        link = by_id.get(sheet.get("relationships:id", ""))
        name = sheet.get("name", "")
        lines.title(f'sheet "{name}"{_HIDDEN.get(sheet.get("state", ""), "")}')
        if link is None or link.path not in package.names:
            lines.add("[its cells are not in the file]")
        elif link.kind in _WITHOUT_CELLS:
            lines.add("[a chart or a dialog, without cells]")
        else:
            package.xml(link.path, _each(cells, lines))
            _on_top(package, link.path, lines)


def _each(cells: _Cells, lines: Lines) -> Each:
    last = 0

    def column(element: Element) -> None:
        # These stand before the rows.
        first, end = (element.get(name, "") for name in ("min", "max"))
        if element.get("hidden") in _YES and first.isdecimal() and end.isdecimal():
            lines.add(hidden_columns(int(first[:6]), int(end[:6])))

    def row(element: Element) -> None:
        nonlocal last
        given = element.get("r", "")
        last = int(given) if given.isdecimal() and len(given) < 9 else last + 1
        said = [text for text in map(cells.of, element.iter("c")) if text]
        if said:
            hidden = " (hidden)" if element.get("hidden") in _YES else ""
            lines.add(f"row {last}{hidden}: {' | '.join(said)}")

    return {"col": column, "row": row}


def hidden_columns(first: int, last: int) -> str:
    if first == last:
        return f"[column {letter(first)} is hidden]"
    return f"[columns {letter(first)} to {letter(last)} are hidden]"


def letter(column: int) -> str:
    name = ""
    while column > 0:
        column, rest = divmod(column - 1, 26)
        name = chr(65 + rest) + name
    return name


def _on_top(package: Package, sheet: str, lines: Lines) -> None:
    """What people have written to a cell, and the boxes, pictures and charts above the cells."""
    for link in package.links(sheet):
        if link.path not in package.names:
            continue
        if link.kind == "comments":
            for one in package.xml(link.path).iter("comment"):
                words = one.find("text")
                said = "" if words is None else _said(words)
                lines.add(f"comment on {one.get('ref', '')}: {said}")
        elif link.kind == "drawing":
            shapes(package.xml(link.path), lines)
            drawn_elsewhere(package, link.path, lines)


def _texts(package: Package, name: str) -> list[str]:
    """Excel keeps each text once, and a cell has its number."""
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


def _forms(styles: Element | None) -> list[str]:
    """For each style of a cell what its number is: a date, a time, a span of time, percent, one
    that nobody sees, or none of them."""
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
    if known == _SPAN:
        return "span"
    if known in _PARTS_OF_A_HUNDRED:
        return "percent"
    return "date" if known in _DATES else "time" if known in _TIMES else ""


def _kind(code: str) -> str:
    if code.strip() == ";;;":
        return "hidden"
    if _HOURS.search(code):
        return "span"
    plain = _QUOTED.sub("", code).casefold()
    if re.search(r"[yd]", plain):
        return "date"
    return "time" if re.search(r"[hs]", plain) else "percent" if "%" in plain else ""


class _Cells:
    def __init__(self, texts: list[str], forms: list[str], is_1904: bool) -> None:
        self._texts = texts
        self._forms = forms
        self._is_1904 = is_1904

    def of(self, cell: Element) -> str:
        value, formula = cell.find("v"), cell.find("f")
        text = "" if value is None else value.text or ""
        kind = cell.get("t", "n")
        form = self._form(cell.get("s", ""))
        if kind == "s":
            text = self._shared(text)
        elif kind == "inlineStr":
            inner = cell.find("is")
            text = "" if inner is None else _said(inner)
        elif kind == "b":
            text = "TRUE" if text == "1" else "FALSE"
        elif kind == "n":
            text = self._number(text, form)
        text = " ".join(text.split())
        # The other cells of a shared formula have an empty one.
        if formula is not None and formula.text:
            text = f"={' '.join(formula.text.split())} -> {text or 'not worked out'}"
        if text and form == "hidden":
            text = named("hidden", text)
        column = cell.get("r", "").rstrip("0123456789")
        return f"{column} {text}".strip() if text else ""

    def _form(self, style: str) -> str:
        at = int(style) if style.isdecimal() and len(style) < 9 else 0
        return self._forms[at] if at < len(self._forms) else ""

    def _shared(self, number: str) -> str:
        if not number.isdecimal() or len(number) > 9:
            return "[a text that is not there]"
        at = int(number)
        return self._texts[at] if at < len(self._texts) else "[a text that is not shown]"

    def _number(self, text: str, form: str) -> str:
        # What is no number, and what is no day of Excel, is shown as it is.
        if form in ("", "hidden") or not _NUMBER.fullmatch(text.lstrip("-")):
            return text
        number = float(text)
        if form == "percent":
            return f"{number * 100:.10g}%" if abs(number) < 1e15 else text
        if number < 0:
            return text
        if number > (_LAST_DAY - _FIRST_DAY).days:
            return text
        since = timedelta(seconds=round(number * 86_400))
        if form == "span" or (form == "time" and number < 1):
            minutes, seconds = divmod(since.days * 86_400 + since.seconds, 60)
            return f"{minutes // 60:02}:{minutes % 60:02}:{seconds:02}"
        first = _FIRST_DAY_OF_1904 if self._is_1904 else _FIRST_DAY
        if not self._is_1904 and number < _NO_DAY + 1:
            if not 1 <= number < _NO_DAY:
                return text
            first += timedelta(days=1)
        if since > _LAST_DAY - first:
            return text
        moment = first + since
        return moment.isoformat(" ") if number % 1 else moment.date().isoformat()
