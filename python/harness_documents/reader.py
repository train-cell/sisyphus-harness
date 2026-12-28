"""One document as text. Its kind is found in the file itself: a name can say anything."""

from __future__ import annotations

from collections.abc import Callable
from typing import Final

from harness_documents import notebook, open_document, pdf, sheets, slides, word
from harness_documents.errors import DocumentFailure, broken
from harness_documents.lines import Full, Lines
from harness_documents.package import Package

MOST_BYTES: Final = 32 << 20
_ZIP: Final = b"PK\x03\x04"
# What older versions of Office write, and also a file that is closed with a password.
_OLD: Final = b"\xd0\xcf\x11\xe0"
# The part with which each begins, where it usually lies.
_KINDS: Final[tuple[tuple[str, Callable[[Package, str, Lines], None]], ...]] = (
    ("word/document.xml", word.read),
    ("xl/workbook.xml", sheets.read),
    ("ppt/presentation.xml", slides.read),
    (open_document.MAIN, open_document.read),
)


def text_of(data: bytes) -> tuple[str, list[str]]:
    """The text, and what a reader of it has to know: what is in the file and not in the text."""
    lines = Lines()
    notes: list[str] = []
    try:
        if data.startswith(_ZIP):
            package = Package(data)
            notes += _beside(package)
            _read(package, lines)
        # What a mail or a browser has written before it does not matter to any reader.
        elif pdf.MARK in data[:1024]:
            notes += pdf.read(data, lines)
        elif data.lstrip(b"\xef\xbb\xbf \t\r\n").startswith(b"{"):
            notebook.read(data, lines)
        else:
            raise _unknown(data)
    except Full:
        notes.append("it has more text than is shown here: the rest is left out")
    except RecursionError as problem:
        raise broken("it has parts in parts without an end") from problem
    if lines.is_empty:
        notes.append("no text was found in it")
    return lines.text, notes


def _read(package: Package, lines: Lines) -> None:
    """Office opens the part that the file names as its beginning, whatever lies below the usual
    name. So this one is read, or the model would have another text than the person."""
    named = [link.path for link in package.links("") if link.kind == "officeDocument"]
    found = []
    for usual, read in _KINDS:
        folder = f"{usual.partition('/')[0]}/"
        for main in [path for path in named if path.startswith(folder)] if named else [usual]:
            if main in package.names:
                found.append((read, main))
    if not found:
        why = "it is a zip and no document that can be read here"
        raise DocumentFailure("ERR_DOCUMENT_KIND", why)
    if len(found) > 1:
        raise broken("it is more than one document, and each program would show another one")
    read, main = found[0]
    read(package, main, lines)


def _unknown(data: bytes) -> DocumentFailure:
    if data.startswith(_OLD):
        why = "it is of an old version of Office or closed with a password: save it in the new form"
    else:
        why = "it is no PDF, no Word, Excel, PowerPoint or OpenDocument file and no notebook"
    return DocumentFailure("ERR_DOCUMENT_KIND", why)


def _beside(package: Package) -> list[str]:
    found: list[str] = []
    names = [name.casefold() for name in package.names]
    if any(
        name.endswith("vbaproject.bin") or name.startswith("basic/") or "/macrosheets/" in name
        for name in names
    ):
        found.append("it has macros: none was run, and their text is not here")
    if any("/embeddings/" in name for name in names):
        found.append("it has other files inside, which are not read")
    if any("/externallinks/" in name for name in names):
        found.append("it points to other files, which are not read")
    if package.has_twins:
        found.append("two of its parts have one name, so another program can show another text")
    return found
