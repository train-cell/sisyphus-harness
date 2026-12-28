"""The text of a PowerPoint file, slide by slide as they are shown, each with the notes of whoever
speaks."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Lines, named
from harness_documents.package import Package

_SAID: Final = frozenset({"t", "br", "tab"})
_NO: Final = ("0", "false")


def read(package: Package, main: str, lines: Lines) -> None:
    paths = {link.own: link.path for link in package.links(main)}
    shown = [one.get("relationships:id", "") for one in package.xml(main).iter("sldId")]
    for number, link in enumerate(shown, start=1):
        path = paths.get(link, "")
        if path not in package.names:
            lines.title(f"slide {number}")
            lines.add("[it is not in the file]")
            continue
        slide = package.xml(path)
        lines.title(f"slide {number}{' (hidden)' if slide.get('show') in _NO else ''}")
        shapes(slide, lines)
        drawn_elsewhere(package, path, lines)
        _said_about(package, path, lines)


def _said_about(package: Package, slide: str, lines: Lines) -> None:
    for link in package.links(slide):
        if link.path not in package.names:
            continue
        if link.kind == "notesSlide":
            notes = Lines()
            shapes(package.xml(link.path), notes, is_note=True)
            for line in notes.text.splitlines():
                lines.add(f"notes: {line}")
        elif link.kind == "comments":
            for one in package.xml(link.path).iter("cm"):
                words = one.find("text")
                said = [_line(paragraph) for paragraph in one.iter("p")]
                _add(lines, " ".join(said if words is None else [words.text or ""]), "comment: ")


def drawn_elsewhere(package: Package, name: str, lines: Lines) -> None:
    """The charts of this part, and the words of the drawings that Office puts in order by itself
    (SmartArt). Both have a part of their own."""
    for link in package.links(name):
        if link.kind == "chart":
            lines.add("[a chart, whose numbers are not here]")
        elif link.kind == "diagramData" and link.path in package.names:
            for paragraph in package.xml(link.path).iter("p"):
                _add(lines, _line(paragraph))


def shapes(elements: Iterable[Element], lines: Lines, *, is_note: bool = False) -> None:
    """What lies on a slide, or above the cells of a sheet."""
    for one in elements:
        about = one.find("*/cNvPr")
        if about is None or about.get("hidden", "0") in _NO:
            _shape(one, lines, is_note)
            continue
        # Somebody has switched it off in the list of what is there.
        inner = Lines()
        _shape(one, inner, is_note)
        for line in filter(None, inner.text.splitlines()):
            lines.add(named("hidden", line))


def _shape(one: Element, lines: Lines, is_note: bool) -> None:
    if one.tag == "txBody":
        if not (is_note and _is_number(one)):
            for paragraph in one.iter("p"):
                _add(lines, _line(paragraph))
    elif one.tag == "tr":
        cells = [" ".join(map(_line, cell.iter("p"))) for cell in one.iter("tc")]
        lines.add(f"| {' | '.join(' '.join(cell.split()) for cell in cells)} |")
    elif one.tag == "pic":
        about = one.find("nvPicPr/cNvPr")
        told = "" if about is None else about.get("descr", "")
        lines.add(named("picture", told) if told else "[picture]")
    # The second form of a shape, for old programs, says the same once more.
    elif one.tag != "Fallback":
        shapes(one, lines, is_note=is_note)


def _add(lines: Lines, text: str, before: str = "") -> None:
    if text.strip():
        lines.add(before + text)


def _is_number(body: Element) -> bool:
    """The number of the slide, which stands on the page of its notes."""
    return any(field.get("type") == "slidenum" for field in body.iter("fld"))


def _line(paragraph: Element) -> str:
    said = (one for one in paragraph.iter() if one.tag in _SAID)
    return "".join(one.text or "" if one.tag == "t" else " " for one in said)
