"""The text of a Word file, in the order in which it is read. Word keeps no pages in the file, so
the places are its headings. What a person does not see on the page (hidden or white text, text that
was taken out) is there too, and is called so."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Lines
from harness_documents.package import Package

MAIN: Final = "word/document.xml"
_WHITE: Final = frozenset({"FFFFFF", "FEFEFE"})
_OFF: Final = frozenset({"0", "false", "off", "none"})


# Half points. Nobody reads letters of two points.
_TINY: Final = 4


@dataclass(frozen=True, slots=True)
class Styles:
    """What the styles of this file say, by their IDs: the level of a heading, and how letters are
    kept from the eye."""

    levels: dict[str, int] = field(default_factory=dict)
    looks: dict[str, str] = field(default_factory=dict)


def read(package: Package, lines: Lines) -> None:
    styles = _styles(package.optional("word/styles.xml"))
    body = package.xml(MAIN).find("body")
    _blocks(Element("body") if body is None else body, lines, styles)
    for start, title in (
        ("word/header", "header of the pages"),
        ("word/footer", "footer of the pages"),
        ("word/footnotes", "footnotes"),
        ("word/endnotes", "endnotes"),
        ("word/comments.xml", "comments"),
    ):
        for name in sorted(one for one in package.names if one.startswith(start)):
            inner = Lines()
            _blocks(package.xml(name), inner, styles)
            if not inner.is_empty:
                lines.title(title)
                for line in filter(None, inner.text.splitlines()):
                    lines.add(line)


def _styles(styles: Element | None) -> Styles:
    """The style of a heading has another ID in each language of Word, and always the same name."""
    found = Styles()
    above: dict[str, str] = {}
    for style in [] if styles is None else styles.iter("style"):
        own = style.get("main:styleId", "")
        name = _value(style.find("name")).casefold()
        word, _, level = name.partition(" ")
        if word == "heading" and level.isascii() and level.isdecimal():
            found.levels[own] = max(1, min(int(level[:3]), 6))
        elif name == "title":
            found.levels[own] = 1
        found.looks[own] = _look(style.find("rPr"))
        above[own] = _value(style.find("basedOn"))
    for own, look in list(found.looks.items()):
        seen = {own}
        higher = above[own]
        while not look and higher in above and higher not in seen:
            seen.add(higher)
            look, higher = found.looks[higher], above[higher]
        found.looks[own] = look
    return found


def _look(about: Element | None) -> str:
    """How letters are kept from the eye, in one word. Empty when they are not."""
    if about is None:
        return ""
    if _is_on(about.find("vanish")) or _is_on(about.find("webHidden")):
        return "hidden"
    if _value(about.find("color")).upper() in _WHITE:
        return "white"
    size = _value(about.find("sz"))
    is_tiny = size.isascii() and size.isdecimal() and int(size[:4]) <= _TINY
    return "tiny" if is_tiny else ""


def _blocks(element: Element, lines: Lines, styles: Styles) -> None:
    for block in element:
        if block.tag == "p":
            text = "".join(_words(block, styles, _look_of(block, "pPr/pStyle", styles)))
            if text.strip():
                lines.add(_mark(block, styles) + text)
        elif block.tag == "tbl":
            for row in block.iter("tr"):
                cells = [" ".join(_cell(cell, styles).split()) for cell in row if cell.tag == "tc"]
                lines.add(f"| {' | '.join(cells)} |")
        elif block.tag != "sectPr":
            # A control, a comment, a note: a box around more of the same.
            _blocks(block, lines, styles)


def _cell(cell: Element, styles: Styles) -> str:
    said = (_words(one, styles, _look_of(one, "pPr/pStyle", styles)) for one in cell.iter("p"))
    return " ".join("".join(words) for words in said)


def _look_of(element: Element, path: str, styles: Styles) -> str:
    return styles.looks.get(_value(element.find(path)), "")


def _mark(paragraph: Element, styles: Styles) -> str:
    about = paragraph.find("pPr")
    if about is None:
        return ""
    level = styles.levels.get(_value(about.find("pStyle")), 0)
    if level:
        return f"{'#' * level} "
    return "- " if about.find("numPr") is not None else ""


def _words(element: Element, styles: Styles, look: str) -> Iterator[str]:
    """`look`: how the letters of this paragraph are kept from the eye by its style."""
    for one in element:
        if one.tag == "r":
            yield from _run(one, styles, look)
        # The second form of a drawing, for old programs, says the same once more.
        elif one.tag not in ("pPr", "Fallback"):
            yield from _words(one, styles, look)


def _run(run: Element, styles: Styles, look: str) -> Iterator[str]:
    text = "".join(_letters(run, styles))
    about = run.find("rPr")
    off = about.find("vanish") if about is not None else None
    # What a run says itself stands above its styles.
    kept = _look(about) or _look_of(run, "rPr/rStyle", styles) or look
    if kept == "hidden" and off is not None and not _is_on(off):
        kept = ""
    yield f"[{kept}: {text}]" if kept and text.strip() else text


def _letters(run: Element, styles: Styles) -> Iterator[str]:
    for one in run:
        if one.tag == "t":
            yield one.text or ""
        elif one.tag == "delText":
            yield f"[deleted: {one.text or ''}]"
        elif one.tag in ("tab", "br", "cr"):
            yield " "
        elif one.tag == "noBreakHyphen":
            yield "-"
        elif one.tag in ("drawing", "pict", "object"):
            yield "[picture]" if one.tag != "object" else "[embedded file]"
            yield from (f" {word}" for word in _words(one, styles, ""))
        elif one.tag == "AlternateContent":
            chosen = one.find("Choice")
            yield from _letters(chosen if chosen is not None else one, styles)
        elif one.tag == "Fallback":
            yield from _letters(one, styles)


def _value(element: Element | None) -> str:
    return "" if element is None else element.get("main:val", "")


def _is_on(element: Element | None) -> bool:
    return element is not None and _value(element).casefold() not in _OFF
