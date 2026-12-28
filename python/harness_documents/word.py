"""The text of a Word file, in the order in which it is read. Word keeps no pages in the file, so
the places are its headings. What a person does not see on the page (hidden or white text, text that
was taken out) is there too, and is called so."""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Lines, named
from harness_documents.looks import NOTHING, Look, inherited, is_white
from harness_documents.package import Package, beside, nearest
from harness_documents.slides import drawn_elsewhere

_OFF: Final = frozenset({"0", "false", "off", "none"})
# Half points. Nobody reads letters of two points.
_TINY: Final = 4
# What stands beside the text, and how one of it is called at its place in the text.
_BESIDE: Final = (
    ("header", "header of the pages", ""),
    ("footer", "footer of the pages", ""),
    ("footnotes", "footnotes", "note"),
    ("endnotes", "endnotes", "endnote"),
    ("comments", "comments", "comment"),
)
_PLACES: Final = {
    "footnoteReference": "note",
    "endnoteReference": "endnote",
    "commentReference": "comment",
}


@dataclass(slots=True)
class Styles:
    """What the styles of this file say, by their IDs: the level of a heading, and how letters are
    kept from the eye."""

    levels: dict[str, int] = field(default_factory=dict)
    looks: dict[str, Look] = field(default_factory=dict)
    # The style of a paragraph that names none.
    usual: str = ""
    # What holds for every letter of which no style says anything.
    base: Look = NOTHING

    def of_paragraph(self, paragraph: Element) -> Look:
        own = _value(paragraph.find("pPr/pStyle"))
        look = self.looks.get(own if own in self.looks else self.usual, NOTHING)
        return look.over(self.base)


def read(package: Package, main: str, lines: Lines) -> None:
    folder = main.rpartition("/")[0]
    links = package.links(main)
    styles = _styles(package.optional(beside(links, "styles", f"{folder}/styles.xml")))
    body = package.xml(main).find("body")
    _blocks([] if body is None else body, lines, styles)
    drawn_elsewhere(package, main, lines)
    for kind, title, word in _BESIDE:
        linked = {link.path for link in links if link.kind == kind}
        usual = {name for name in package.names if name.startswith(f"{folder}/{kind}")}
        for name in sorted(linked or usual):
            part = package.optional(name)
            inner = Lines()
            for one in [] if part is None else part:
                _beside(one, word, inner, styles)
            if not inner.is_empty:
                lines.title(title)
                for line in filter(None, inner.text.splitlines()):
                    lines.add(line)


def _beside(element: Element, word: str, lines: Lines, styles: Styles) -> None:
    own = Lines()
    _blocks([element], own, styles)
    name = f"{word} {_short(element, 'id')}: " if word and element.get("main:id") else ""
    for line in filter(None, own.text.splitlines()):
        lines.add(name + line)
        name = ""


def _styles(styles: Element | None) -> Styles:
    """The style of a heading has another ID in each language of Word, and always the same name."""
    found = Styles()
    if styles is None:
        return found
    found.base = _look(styles.find("docDefaults/rPrDefault/rPr"))
    looks: dict[str, Look] = {}
    above: dict[str, str] = {}
    for style in styles.iter("style"):
        own = style.get("main:styleId", "")
        name = _value(style.find("name")).casefold()
        word, _, level = name.partition(" ")
        if word == "heading" and level.isascii() and level.isdecimal():
            found.levels[own] = max(1, min(int(level[:3]), 6))
        elif name == "title":
            found.levels[own] = 1
        looks[own] = _look(style.find("rPr"))
        above[own] = _value(style.find("basedOn"))
        is_usual = style.get("main:default", "0").casefold() not in _OFF
        if is_usual and style.get("main:type", "paragraph") == "paragraph":
            found.usual = own
    found.looks = inherited(looks, above)
    return found


def _look(about: Element | None) -> Look:
    if about is None:
        return NOTHING
    hides = [one for one in (about.find("vanish"), about.find("webHidden")) if one is not None]
    size = _value(about.find("sz"))
    return Look(
        any(map(_is_on, hides)) if hides else None,
        is_white(_value(about.find("color"))),
        int(size[:4]) <= _TINY if size.isascii() and size.isdecimal() else None,
    )


def _blocks(blocks: Iterable[Element], lines: Lines, styles: Styles) -> None:
    for block in blocks:
        if block.tag == "p":
            text = "".join(_words(block, styles, styles.of_paragraph(block)))
            if text.strip():
                lines.add(_mark(block, styles) + text)
        elif block.tag == "tbl":
            for row in nearest(block, "tr"):
                cells = [_cell(cell, styles) for cell in nearest(row, "tc")]
                said = f"| {' | '.join(cells)} |"
                lines.add(named("hidden", said) if _is_on(row.find("trPr/hidden")) else said)
        elif block.tag == "altChunk":
            lines.add("[a part in another form, which is not read]")
        elif block.tag not in ("sectPr", "Fallback"):
            # A control, a comment, a note: a box around more of the same.
            _blocks(block, lines, styles)


def _cell(cell: Element, styles: Styles) -> str:
    """A table in a cell stands there as its words, one after the other."""
    said = ("".join(_words(one, styles, styles.of_paragraph(one))) for one in nearest(cell, "p"))
    return " ".join(" ".join(said).split())


def _mark(paragraph: Element, styles: Styles) -> str:
    about = paragraph.find("pPr")
    if about is None:
        return ""
    level = styles.levels.get(_value(about.find("pStyle")), 0)
    if level:
        return f"{'#' * level} "
    return "- " if about.find("numPr") is not None else ""


def _words(element: Element, styles: Styles, look: Look) -> Iterator[str]:
    """`look`: how the letters of this paragraph are kept from the eye by its style."""
    for one in element:
        if one.tag == "r":
            yield from _run(one, styles, look)
        elif one.tag == "p":
            # A box of text has paragraphs of its own.
            yield " "
            yield from _words(one, styles, styles.of_paragraph(one))
        elif one.tag == "moveFrom":
            text = "".join(_words(one, styles, look))
            yield named("moved away", text) if text.strip() else text
        # The second form of a drawing, for old programs, says the same once more.
        elif one.tag not in ("pPr", "Fallback"):
            yield from _words(one, styles, look)


def _run(run: Element, styles: Styles, look: Look) -> Iterator[str]:
    text = "".join(_letters(run, styles))
    # What a run says itself stands above its styles.
    by_name = styles.looks.get(_value(run.find("rPr/rStyle")), NOTHING)
    kept = _look(run.find("rPr")).over(by_name).over(look).word
    yield named(kept, text) if kept and text.strip() else text


def _letters(run: Element, styles: Styles) -> Iterator[str]:
    for one in run:
        if one.tag == "t":
            yield one.text or ""
        elif one.tag == "delText":
            yield named("deleted", one.text or "")
        elif one.tag in ("tab", "br", "cr", "ptab"):
            yield " "
        elif one.tag == "noBreakHyphen":
            yield "-"
        elif one.tag in _PLACES:
            yield f"[{_PLACES[one.tag]} {_short(one, 'id')}]"
        elif one.tag == "sym":
            yield f"[sign {_short(one, 'char')} of {_short(one, 'font')}]"
        elif one.tag == "fldChar":
            box = one.find("ffData/checkBox")
            if box is not None:
                tick = box.find("checked")
                yield "[x]" if _is_on(box.find("default") if tick is None else tick) else "[ ]"
        elif one.tag == "ruby":
            # The reading that stands above the letters says the same once more.
            for base in one.iter("rubyBase"):
                yield from _words(base, styles, NOTHING)
        elif one.tag in ("drawing", "pict", "object"):
            yield "[picture]" if one.tag != "object" else "[embedded file]"
            yield from _words(one, styles, styles.base)
        elif one.tag == "AlternateContent":
            chosen = one.find("Choice")
            yield from _letters(chosen if chosen is not None else one, styles)
        elif one.tag == "Fallback":
            yield from _letters(one, styles)


def _short(element: Element, name: str) -> str:
    """A name or a number. Anybody can write there, so only a short word is taken."""
    return re.sub(r"[^\w -]", "", element.get(f"main:{name}", ""))[:40] or "?"


def _value(element: Element | None) -> str:
    return "" if element is None else element.get("main:val", "")


def _is_on(element: Element | None) -> bool:
    return element is not None and _value(element).casefold() not in _OFF
