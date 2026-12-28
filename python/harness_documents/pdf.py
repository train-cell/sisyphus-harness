"""The text of a PDF, page by page. The pages are taken apart by `pypdf`, which has limits of its
own for what a page may unpack to. A page that is only a picture has no text, and is called so."""

from __future__ import annotations

import io
import logging
import time
import unicodedata
from typing import Final

from pypdf import PageObject, PdfReader
from pypdf.errors import DependencyError, PyPdfError
from pypdf.generic import DictionaryObject

from harness_documents.errors import broken
from harness_documents.lines import Lines

MARK: Final = b"%PDF-"
# A page that a person reads takes some hundredths of a second.
LONGEST_S: Final = 40.0
# A few can be marks of a list, which have a font of their own.
MOST_ODD: Final = 20
_CLOSED: Final = "it is closed with a password"
# Whether a password is asked for cannot be said without AES either.
_LOCKED: Final = (
    "it is locked with AES, which is not opened here, also when it asks for no password: "
    "save or print it as a new PDF without a protection"
)


def read(data: bytes, lines: Lines) -> list[str]:
    """The answer is what the reader of the text has to know."""
    # It writes a warning for each thing that it had to guess.
    logging.disable(logging.CRITICAL)
    notes: list[str] = []
    try:
        book = PdfReader(io.BytesIO(data), strict=False)
        # Many files are closed with an empty password: everybody can read them, not change them.
        if book.is_encrypted and not book.decrypt(""):
            raise broken(_CLOSED)
        count = len(book.pages)
    except DependencyError as problem:
        raise broken(_LOCKED) from problem
    except _OF_A_DAMAGED_FILE as problem:
        raise broken("it is no PDF, or it is damaged") from problem
    ends = time.monotonic() + LONGEST_S
    silent = 0
    for number in range(count):
        if time.monotonic() > ends:
            notes.append(f"only its first {number} pages of {count} were read: the rest takes long")
            break
        lines.title(f"page {number + 1}")
        silent += _page(book, number, lines)
    if silent:
        some = f"{silent} of its {count} pages have no text that can be read"
        notes.append(f"{some}: they are pictures, for example from a scanner, or damaged")
    if _of_nobody(lines.text) >= MOST_ODD:
        why = "its letters have no names in the file"
        notes.append(f"{why}, so what stands here can be wrong: compare it with the page")
    return notes + _beside(book)


def _of_nobody(text: str) -> int:
    """How many signs no language has. They come out when a file knows only shapes of letters."""
    return sum(unicodedata.category(letter) in ("Cn", "Co") for letter in text)


# The parts of a damaged file are of any kind, and `pypdf` finds that out in many ways. A part for
# which it wants another library counts as well.
_OF_A_DAMAGED_FILE: Final = (
    PyPdfError, ArithmeticError, AssertionError, AttributeError, DependencyError, LookupError,
    NotImplementedError, OSError, TypeError, ValueError,
)  # fmt: skip


def _page(book: PdfReader, number: int, lines: Lines) -> bool:
    """Whether the page has no text."""
    said, told = [], []
    try:
        page = book.pages[number]
        said = [line for line in page.extract_text().splitlines() if line.strip()]
        told = [f"notes: {remark}" for remark in _remarks(page)]
    except _OF_A_DAMAGED_FILE as problem:
        if isinstance(problem, DependencyError) and book.is_encrypted:
            raise broken(_LOCKED) from problem
        # intentionally ignored: one damaged page does not take the others away, and it is named
        told = ["[a part of this page is damaged and cannot be read]"]
    for line in said + told:
        lines.add(line)
    return not said and not told


def _remarks(page: PageObject) -> list[str]:
    """What people have written onto the page afterwards, and into the fields of a form."""
    found = []
    for one in page.annotations or []:
        about = one.get_object()
        text = about.get("/Contents")
        field, value = about.get("/T"), about.get("/V")
        if isinstance(text, str) and text.strip():
            found.append(text)
        if isinstance(field, str) and isinstance(value, str) and value.strip():
            found.append(f"{field}: {value}")
    return found


def _beside(book: PdfReader) -> list[str]:
    try:
        root = book.trailer["/Root"].get_object()
        if not isinstance(root, DictionaryObject):
            return []
        names, begins = root.get("/Names"), root.get("/OpenAction")
        inside = None if names is None else names.get_object()
        first = None if begins is None else begins.get_object()
    except _OF_A_DAMAGED_FILE:
        # intentionally ignored: the text of the pages is there, and only this list is damaged
        return []
    found: list[str] = []
    inside = inside if isinstance(inside, DictionaryObject) else {}
    if "/EmbeddedFiles" in inside:
        found.append("it has other files inside, which are not read")
    if "/JavaScript" in inside or (isinstance(first, DictionaryObject) and "/JS" in first):
        found.append("it has a program inside: it was not run, and its text is not here")
    return found
