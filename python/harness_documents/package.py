"""A document that is a zip with XML inside. Nobody believes what it says about its own size, and
none of its XML may bring entities, names of files or addresses of its own."""

from __future__ import annotations

import io
import posixpath
import re
import zipfile
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from typing import Final
from xml.etree.ElementTree import Element, TreeBuilder
from xml.parsers import expat

from harness_documents.errors import broken, too_large

MOST_PARTS: Final = 20_000
# All parts of one document together, as they are when they are unpacked.
MOST_UNPACKED: Final = 256 << 20
# A part that is held as a whole. A sheet and its texts are read row by row instead.
MOST_HELD: Final = 48 << 20
MOST_ELEMENTS: Final = 4_000_000
# So many are in memory at the same moment, with some 300 bytes for each.
MOST_AT_ONCE: Final = 1_000_000
DEEPEST: Final = 400
_PIECE: Final = 1 << 16
_PLAIN_NAME: Final = re.compile(r"[A-Za-z0-9_./-]{1,80}")

type Each = Mapping[str, Callable[[Element], None]]


@dataclass(frozen=True, slots=True)
class Link:
    """From one part of an Office file to another one inside of it. `kind` is one word, for example
    `styles`."""

    own: str
    kind: str
    path: str


class Package:
    def __init__(self, data: bytes) -> None:
        try:
            self._zip = zipfile.ZipFile(io.BytesIO(data))
            members = self._zip.infolist()
        except (zipfile.BadZipFile, ValueError, OSError, NotImplementedError) as problem:
            raise broken("it is no document of this kind, or it is damaged") from problem
        if len(members) > MOST_PARTS:
            raise too_large(f"it has {len(members)} parts, more than {MOST_PARTS}")
        if any(one.flag_bits & 1 for one in members):
            raise broken("it is closed with a password")
        self._members = {one.filename: one for one in members}
        # Programs differ in which of two they open. For Office a large letter is a small one.
        self.has_twins = len({one.filename.casefold() for one in members}) < len(members)
        self._left = MOST_UNPACKED
        self._elements = MOST_ELEMENTS

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(self._members)

    def pieces(self, name: str, most: int = MOST_UNPACKED) -> Iterator[bytes]:
        """The unpacked bytes, counted as they come."""
        used = 0
        try:
            with self._zip.open(self._members[name]) as part:
                while piece := part.read(_PIECE):
                    used += len(piece)
                    self._left -= len(piece)
                    if used > most or self._left < 0:
                        raise too_large(f"{called(name)} is larger than a document may be")
                    yield piece
        except KeyError as problem:
            raise broken(f"{called(name)} is missing in it") from problem
        except (zipfile.BadZipFile, EOFError, OSError, NotImplementedError, ValueError) as problem:
            raise broken(f"{called(name)} is damaged in it") from problem
        except Exception as problem:
            # `zlib.error` and what other ways to pack have of their own.
            if type(problem).__module__ in ("zlib", "_lzma", "_bz2"):
                raise broken(f"{called(name)} is damaged in it") from problem
            raise

    def xml(self, name: str, each: Each | None = None) -> Element:
        """The part as a tree. An element that `each` names is given away when it ends, and is no
        longer in the tree then, so a part of any length needs little memory."""
        tree = _Tree(name, each or {}, self._elements)
        most = MOST_UNPACKED if each else MOST_HELD
        for piece in self.pieces(name, most):
            tree.feed(piece)
        self._elements = tree.room
        return tree.close()

    def optional(self, name: str) -> Element | None:
        return self.xml(name) if name in self._members else None

    def links(self, name: str) -> list[Link]:
        """What a part of an Office file points to in the same file. The empty name is the file."""
        folder, _, own = name.rpartition("/")
        found = self.optional(f"{folder}/_rels/{own}.rels" if folder else f"_rels/{own}.rels")
        inside: list[Link] = []
        for one in [] if found is None else found:
            if one.get("TargetMode") == "External":
                continue
            target = one.get("Target", "")
            path = target.lstrip("/") if target.startswith("/") else posixpath.join(folder, target)
            kind = one.get("Type", "").rpartition("/")[2]
            inside.append(Link(one.get("Id", ""), kind, posixpath.normpath(path)))
        return inside


def called(name: str) -> str:
    """How a refusal names a part. Whoever made the file has chosen the name, and a refusal is read
    as words of ours."""
    return name if _PLAIN_NAME.fullmatch(name) else "one of its parts"


def beside(links: list[Link], kind: str, usual: str) -> str:
    """The one part of this kind. The program of a person goes by the link and not by the name."""
    return next((link.path for link in links if link.kind == kind), usual)


class _Tree:
    """Elements with the last part of their names. An attribute from another list of names has the
    last word of that list in front (`relationships:id`), because one word can stand there twice."""

    def __init__(self, name: str, each: Each, room: int) -> None:
        self._name = called(name)
        self._each = each
        self.room = room
        self._builder = TreeBuilder()
        self._open: list[Element] = []
        # How many elements stood in the tree before each of the open ones.
        self._before: list[int] = []
        self._now = 0
        self._parser = expat.ParserCreate(namespace_separator="}")
        self._parser.buffer_text = True
        self._parser.StartDoctypeDeclHandler = self._refuses
        self._parser.StartElementHandler = self._begins
        self._parser.EndElementHandler = self._ends
        self._parser.CharacterDataHandler = self._says

    def feed(self, piece: bytes) -> None:
        self._parse(piece, False)

    def close(self) -> Element:
        self._parse(b"", True)
        return self._builder.close()

    def _parse(self, piece: bytes, is_last: bool) -> None:
        try:
            self._parser.Parse(piece, is_last)
        except (expat.ExpatError, ValueError, LookupError) as problem:
            raise broken(f"{self._name} is no XML that can be read") from problem

    def _refuses(self, *_: object) -> None:
        raise broken(f"{self._name} brings names of its own (a DOCTYPE), which no document needs")

    def _begins(self, name: str, given: dict[str, str]) -> None:
        self.room -= 1
        self._before.append(self._now)
        self._now += 1
        if self.room < 0 or self._now > MOST_AT_ONCE:
            raise too_large("it has more elements than a document may have")
        if len(self._open) >= DEEPEST:
            raise broken(f"{self._name} has elements in elements without an end")
        attributes = {_attribute(key): value for key, value in given.items()}
        self._open.append(self._builder.start(name.rpartition("}")[2], attributes))

    def _ends(self, name: str) -> None:
        plain = name.rpartition("}")[2]
        self._builder.end(plain)
        element, before = self._open.pop(), self._before.pop()
        give = self._each.get(plain)
        if give is not None and self._open:
            give(element)
            above = self._open[-1]
            if len(above) and above[-1] is element:
                del above[-1]
                self._now = before

    def _says(self, text: str) -> None:
        self._builder.data(text)


def nearest(element: Element, tag: str) -> Iterator[Element]:
    """The elements of this kind below this one, and none that lies in another one of them."""
    for one in element:
        if one.tag == tag:
            yield one
        else:
            yield from nearest(one, tag)


def _attribute(name: str) -> str:
    space, _, own = name.rpartition("}")
    # `…/2006/main`, and `…:xmlns:text:1.0`, where a version stands behind the word.
    said = [part for part in re.split("[/:]", space) if part and not part[0].isdigit()]
    return f"{said[-1]}:{own}" if said else own
