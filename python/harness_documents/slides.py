"""The text of a PowerPoint file, slide by slide as they are shown, each with the notes of whoever
speaks."""

from __future__ import annotations

from typing import Final
from xml.etree.ElementTree import Element

from harness_documents.lines import Lines
from harness_documents.package import Package

MAIN: Final = "ppt/presentation.xml"


def read(package: Package, lines: Lines) -> None:
    links = package.links(MAIN)
    shown = [one.get("relationships:id", "") for one in package.xml(MAIN).iter("sldId")]
    for number, link in enumerate(shown, start=1):
        path = links.get(link, "")
        if path not in package.names:
            lines.title(f"slide {number}")
            lines.add("[it is not in the file]")
            continue
        slide = package.xml(path)
        lines.title(f"slide {number}{' (hidden)' if slide.get('show') in ('0', 'false') else ''}")
        _shapes(slide, lines)
        for name in package.links(path).values():
            if "notesSlides/" in name and name in package.names:
                notes = Lines()
                _shapes(package.xml(name), notes, is_note=True)
                for line in notes.text.splitlines():
                    lines.add(f"notes: {line}")


def _shapes(element: Element, lines: Lines, *, is_note: bool = False) -> None:
    for one in element:
        if one.tag == "txBody":
            if not (is_note and _is_number(one)):
                for paragraph in one.iter("p"):
                    text = "".join(_letters(paragraph))
                    if text.strip():
                        lines.add(text)
        elif one.tag == "tr":
            cells = [" ".join(" ".join(_letters(cell)).split()) for cell in one.iter("tc")]
            lines.add(f"| {' | '.join(cells)} |")
        elif one.tag == "pic":
            about = one.find("nvPicPr/cNvPr")
            told = "" if about is None else about.get("descr", "")
            lines.add(f"[picture: {told}]" if told else "[picture]")
        # The second form of a shape, for old programs, says the same once more.
        elif one.tag != "Fallback":
            _shapes(one, lines, is_note=is_note)


def _is_number(body: Element) -> bool:
    """The number of the slide, which stands on the page of its notes."""
    return any(field.get("type") == "slidenum" for field in body.iter("fld"))


def _letters(element: Element) -> list[str]:
    return [one.text or "" if one.tag == "t" else " " for one in element.iter() if one.tag in _SAID]


_SAID: Final = frozenset({"t", "br", "tab"})
