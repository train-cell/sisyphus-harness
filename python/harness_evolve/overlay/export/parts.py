"""What is in a file, also when it is packed: every text and every binary part, each with the way
to it.

What cannot be read says so. Nobody may take "nothing was found" for something that nobody has
read.
"""

from __future__ import annotations

import bz2
import gzip
import io
import lzma
import math
import re
import sqlite3
import struct
import tarfile
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import closing
from dataclasses import dataclass, replace
from functools import partial
from typing import Final

from harness_dev.repo import decode_text

LARGEST: Final = 8 << 20
# How the reason begins when a file is not whole.
DAMAGED: Final = ("it is damaged", "it cannot be opened")
_MOST_BYTES: Final = 64 << 20
_MOST_ENTRIES: Final = 2000
_DEEPEST: Final = 4
_PICTURES: Final = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")
# Formats whose bytes look like chance and that keep nothing about a person except as plain text,
# which is looked for in every binary file.
_DENSE: Final = (b"\x00asm", b"OTTO", b"ttcf", b"\x00\x01\x00\x00\x00")
_SOUNDS: Final = (
    b"OggS",
    b"fLaC",
    b"ID3",
    b"\xff\xfb",
    b"\xff\xf3",
    b"\xff\xf2",
    b"#!AMR",
    b"caff",
)
# Each begins with bytes that no text has at its beginning.
_PACKED: Final = {
    b"7z\xbc\xaf\x27\x1c": "a 7z archive",
    b"Rar!\x1a\x07": "a rar archive",
    b"\x28\xb5\x2f\xfd": "a zstd archive",
    b"\x04\x22\x4d\x18": "an lz4 archive",
    b"xar!\x00": "a macOS package",
    b"MSCF\x00\x00\x00\x00": "a cab archive",
    b"\x1f\x9d": "a compressed file of an old kind",
    b"LZIP\x01": "an lzip archive",
    b"%PDF-": "a PDF",
    b"age-encryption.org/v": "an encrypted file",
    b"Salted__": "an encrypted file",
    b"\x00GITCRYPT\x00": "an encrypted file",
    b"\xd0\xcf\x11\xe0": "a document of an old office program",
    b"\x1a\x45\xdf\xa3": "a film, a recording or a photo of a phone",
    b"wOF2": "a font of the kind WOFF2",
    # Each piece of these can be packed on its own, and a name in it is torn then.
    b"PAR1": "a table that packs its pieces",
    b"Obj\x01": "a table that packs its pieces",
    b"ARROW1\x00\x00": "a table that packs its pieces",
    b"\x89HDF\r\n\x1a\n": "a table that packs its pieces",
    b"mozLz40\x00": "an lz4 archive",
}
_CHANCE: Final = 7.3
# Below this size bytes of chance do not have every value yet. Then it counts how few come twice.
_ENOUGH: Final = 2048
_SMALLEST: Final = 16
_MOST_DIFFERENT: Final = 0.9
# What a text was written in before there was UTF-8, here and on the computers of others.
OLD: Final = ("cp1253", "cp1252", "iso8859-7", "cp737", "cp869", "mac-greek")
# No program writes one of these into a text.
_NO_WRITING: Final = re.compile(rb"[\x00-\x07\x0e-\x1a\x1c-\x1f]")
# What stands between letters in no language. A text has few of them.
_ODD: Final = re.compile(r"[^\x00-\x7f\w]")
_FEW: Final = 0.15
# The beginning of a packed file in the middle of another one, with so much of each that chance does
# not make it. The packages of Debian have them, and fonts with drawings.
_IN_THE_MIDDLE: Final = re.compile(
    rb"\x1f\x8b\x08[\x00-\x1f].{4}[\x00\x02\x04][\x00-\x13\xff]|PK\x03\x04[\x0a-\x3f]\x00"
    rb"|\xfd7zXZ\x00|BZh[1-9]1AY&SY|7z\xbc\xaf\x27\x1c\x00|\x28\xb5\x2f\xfd|%PDF-[12]\.",
    re.DOTALL,
)
# In the data beside a photo, also when nobody has packed it into Exif.
_PLACE: Final = re.compile(rb"GPSLatitude|photoshop:City|Iptc4xmpCore:Location")


@dataclass(frozen=True, slots=True)
class Part:
    # The names on the way into it. Empty: the file itself.
    inside: tuple[str, ...]
    text: str | None = None
    data: bytes | None = None
    # Why nobody can read it.
    closed: str | None = None
    # Or a recording. What can be seen or heard nobody has looked at.
    is_picture: bool = False
    # The place on which a picture was taken stands in it.
    has_place: bool = False


class _Closed(Exception):
    pass


_DAMAGED: Final = (
    zipfile.BadZipFile,
    tarfile.TarError,
    lzma.LZMAError,
    zlib.error,
    struct.error,
    sqlite3.Error,
)


class _Room:
    """What one file may unpack to. A small one can stand for terabytes."""

    def __init__(self) -> None:
        self._left = _MOST_BYTES
        self._entries = _MOST_ENTRIES

    def entry(self) -> None:
        self._entries -= 1
        if self._entries < 0:
            raise _Closed(f"it holds more than {_MOST_ENTRIES} files")

    def read(self, stream: Callable[[int], bytes]) -> bytes:
        data = stream(min(LARGEST, self._left) + 1)
        self._left -= len(data)
        if self._left < 0 or len(data) > LARGEST:
            raise _Closed("it is too large")
        return data


def parts_of(data: bytes) -> Iterator[Part]:
    yield from _parts(data, (), _Room())


# Two bytes say too little about something as short as a checksum: one of 12,000 begins like a file.
_CHECKSUM: Final = 64
_BY_CHANCE: Final = re.compile(
    rb"\x1f\x8b(?!\x08[\x00-\x1f])|\x1f\x9d(?![\x09-\x10\x89-\x90])|\xff[\xf2\xf3\xfb]", re.DOTALL
)


def must_be_opened(data: bytes) -> bool:
    """It is one of the kinds that this module knows, and its bytes alone say nothing."""
    if len(data) <= _CHECKSUM and _BY_CHANCE.match(data):
        return False
    return data.startswith((*_PACKED, *_SOUNDS)) or any(fits(data) for fits, _ in _KINDS)


def texts_of(data: bytes) -> list[str]:
    """The text of a file, in every encoding in which it can have been written. None of them: it is
    no text."""
    text = decode_text(data)
    if text is None or "\ufffd" not in text or _is_whole(data):
        return [] if text is None else [text]
    if _NO_WRITING.search(data):
        return []
    # Also as it is: one damaged letter does not make another writing of it.
    every = (text, *(_with_old_lines(data, name) for name in OLD))
    return [one for one in every if _is_written(one)]


def _with_old_lines(data: bytes, name: str) -> str:
    """Somebody can have added lines with an old program to a file that was right."""
    return b"\n".join(
        line if _is_utf_8(line) else line.decode(name, "replace").encode()
        for line in data.split(b"\n")
    ).decode()


def _is_whole(data: bytes) -> bool:
    """The sign for a letter that is lost can stand in the file itself."""
    return data.startswith((b"\xff\xfe", b"\xfe\xff")) or _is_utf_8(data)


def _is_utf_8(data: bytes) -> bool:
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _is_written(text: str) -> bool:
    return len(_ODD.findall(text)) <= len(text) * _FEW


def _parts(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    if len(data) > LARGEST:
        yield Part(inside, closed="it is too large")
        return
    if len(inside) > _DEEPEST:
        yield Part(inside, closed="too many archives in each other")
        return
    try:
        opened = next((opens for fits, opens in _KINDS if fits(data)), None)
        if opened is not None:
            yield from opened(data, inside, room)
            return
    except _Closed as problem:
        yield Part(inside, closed=str(problem))
        return
    except _DAMAGED as why:
        yield Part(inside, closed=f"it is damaged ({type(why).__name__})")
        return
    except (OSError, EOFError, ValueError, NotImplementedError, RuntimeError) as why:
        yield Part(inside, closed=f"it cannot be opened ({type(why).__name__})")
        return
    # By its beginning and before anything else: a small one can look like a text.
    kind = next((kind for start, kind in _PACKED.items() if data.startswith(start)), None)
    if kind is not None:
        yield Part(inside, closed=f"it is {kind}")
        return
    texts = texts_of(data)
    if texts:
        yield from (Part(inside, text=text) for text in texts)
    elif (said := _unpacked(data)) is not None:
        # A small file can look like this by chance, so it is read as it stands too.
        yield Part(inside, data=data)
        try:
            inner = room.read(io.BytesIO(said).read)
        except _Closed as problem:
            yield Part(inside, closed=str(problem))
            return
        yield from _parts(inner, (*inside, "(zlib)"), room)
    elif not data.startswith((*_DENSE, *_SOUNDS)) and _is_closed(data):
        yield Part(inside, closed="it is something packed or encrypted")
    else:
        yield Part(inside, data=data, is_picture=data.startswith(_SOUNDS))
        if _IN_THE_MIDDLE.search(data):
            yield Part(inside, closed="something packed stands in the middle of it")


def _unpacked(data: bytes) -> bytes | None:
    """Packed without a mark, as git and many programs do it: only the way back says so. None also
    when it is too large, and then its bytes say that it is packed."""
    for bits in (zlib.MAX_WBITS, -zlib.MAX_WBITS):
        opened = zlib.decompressobj(bits)
        try:
            said = opened.decompress(data, LARGEST)
        except zlib.error:
            continue  # intentionally ignored: it is not packed like this
        if opened.eof and not opened.unused_data:
            return said
    return None


def _is_closed(data: bytes) -> bool:
    """Also when a head stands before it that can be read."""
    return _looks_like_chance(data) or _looks_like_chance(data[len(data) // 2 :])


def _looks_like_chance(data: bytes) -> bool:
    size = len(data)
    if size < _SMALLEST:
        return False
    counts = Counter(data).values()
    if size < _ENOUGH:
        return len(counts) >= _MOST_DIFFERENT * 256 * (1 - (255 / 256) ** size)
    return -sum(one / size * math.log2(one / size) for one in counts) > _CHANCE


# ---------- archives ----------


def _zip(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        # Bytes before, between and after the files, the notes and the names of who packed it.
        yield Part(inside, data=_frame(data, archive))
        # They are packed in a way of their own, in which a name is torn.
        if any(entry.filename.endswith(".iwa") for entry in archive.infolist()):
            raise _Closed("it is a document of Pages, Numbers or Keynote")
        for entry in archive.infolist():
            room.entry()
            way = (*inside, entry.filename)
            yield Part(way, text=entry.filename)
            if entry.comment:
                yield Part(way, text=entry.comment.decode("utf-8", "replace"))
            if entry.is_dir():
                continue
            if entry.flag_bits & 0x1:
                yield Part(way, closed="it is encrypted")
                continue
            with archive.open(entry) as file:
                yield from _parts(room.read(file.read), way, room)


def _frame(data: bytes, archive: zipfile.ZipFile) -> bytes:
    kept, at = bytearray(), 0
    for entry in sorted(archive.infolist(), key=lambda one: one.header_offset):
        start = entry.header_offset
        names = sum(struct.unpack("<HH", data[start + 26 : start + 30]))
        begin = start + 30 + names
        kept += data[at:begin]
        if _IN_THE_MIDDLE.search(data, at, start):
            raise _Closed("it holds a file that its own list does not name")
        at = max(at, begin + entry.compress_size)
    return bytes(kept + data[at:])


def _tar(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        for entry in archive:
            room.entry()
            head = (entry.name, entry.linkname, entry.uname, entry.gname)
            said = "\n".join(one for one in (*head, *entry.pax_headers.values()) if one)
            # An old program has written the names in the letters of its computer.
            names = texts_of(said.encode("utf-8", "surrogateescape"))
            way = (*inside, (names or ["•"])[0].split("\n", 1)[0])
            yield from (Part(way, text=one) for one in names)
            if entry.isreg() and (file := archive.extractfile(entry)) is not None:
                yield from _parts(room.read(file.read), way, room)
        # Python stops at the first end, and somebody can have hung two of them together.
        yield from _behind(data[archive.offset :], inside, room)


def _gzip(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as file:
        yield from _parts(room.read(file.read), (*inside, "(gzip)"), room)
    yield Part(inside, data=_heads(data, room))


def _heads(data: bytes, room: _Room) -> bytes:
    """The name of the file that was packed stands before the packed part, and a note. A program
    that writes a log hangs many of them together."""
    kept, rest = list[bytes](), data
    while rest.startswith(b"\x1f\x8b"):
        room.entry()
        flags, at = rest[3], 10
        if flags & 4:
            at += 2 + struct.unpack("<H", rest[at : at + 2])[0]
        for one in (8, 16):
            if flags & one:
                at = rest.index(b"\0", at) + 1
        kept.append(rest[:at])
        opened = zlib.decompressobj(-zlib.MAX_WBITS)
        opened.decompress(rest[at + (flags & 2) :])
        rest = opened.unused_data[8:].lstrip(b"\0")
    return b"\n".join(kept)


def _bz2(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    opened = bz2.BZ2Decompressor()
    yield from _parts(room.read(partial(opened.decompress, data)), (*inside, "(bzip2)"), room)
    if not opened.eof:
        raise EOFError
    yield from _behind(opened.unused_data, inside, room)


def _xz(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with lzma.LZMAFile(io.BytesIO(data)) as file:
        yield from _parts(room.read(file.read), (*inside, "(xz)"), room)


# ---------- a database ----------


def _database(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    """Between two values of a row there is nothing, so each is read for itself. Of what was deleted
    only the bytes are there."""
    yield Part(inside, data=data)
    # One that writes into a second file first cannot be opened in memory. Two numbers say so.
    whole = data[:18] + (b"\1\1" if data[18:20] == b"\2\2" else data[18:20]) + data[20:]
    with closing(sqlite3.connect(":memory:")) as held:
        # Some builds of Python leave `deserialize` out. Then it cannot be read here, and that
        # counts as unreadable, as a damaged database does.
        if not hasattr(held, "deserialize"):
            raise _Closed("this Python cannot read a database in memory")
        held.deserialize(whole)
        held.execute("PRAGMA trusted_schema = OFF")
        held.text_factory = lambda text: text.decode("utf-8", "replace")
        tables = "SELECT name FROM sqlite_master WHERE type = 'table' AND rootpage > 0"
        for (table,) in held.execute(tables).fetchall():
            said = list[str]()
            for row in held.execute('SELECT * FROM "' + table.replace('"', '""') + '"'):
                for value in row:
                    if isinstance(value, bytes):
                        room.entry()
                        yield from _parts(value, (*inside, table), room)
                    elif value is not None:
                        said.append(str(value))
            yield Part((*inside, table), text="\n".join(said))


# ---------- pictures ----------


def _picture(inside: tuple[str, ...], data: bytes, has_place: bool = False) -> Part:
    return Part(
        inside, data=data, is_picture=True, has_place=has_place or _PLACE.search(data) is not None
    )


def _behind(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    """After the end of a picture there can be another file: a phone puts a film there."""
    if rest := data.lstrip(b"\0"):
        yield from _parts(rest, (*inside, "(behind it)"), room)


def _png(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    chunks, end = _chunks(data)
    # The names and the texts. The pixels are packed, and in them only chance could look like
    # something.
    said = [kind + b"\0" + body for kind, body in chunks if kind not in (b"IDAT", b"fdAT")]
    yield _picture(inside, b"\n".join(said))
    for kind, body in chunks:
        if kind == b"eXIf":
            yield Part((*inside, "Exif"), data=body, has_place=_has_place(body))
        if kind == b"tEXt" and (profile := _profile(body.partition(b"\0")[2])):
            yield from _camera((*inside, kind.decode()), profile)
        packed = None
        if kind in (b"zTXt", b"iCCP"):
            packed = body.partition(b"\0")[2][1:]
        elif kind == b"iTXt" and body.partition(b"\0")[2][:1] == b"\1":
            packed = body.split(b"\0", 4)[-1]
        if packed is not None:
            text = room.read(partial(zlib.decompressobj().decompress, packed))
            yield replace(_picture((*inside, kind.decode()), text), is_picture=False)
            if profile := _profile(text):
                yield from _camera((*inside, kind.decode()), profile)
    yield from _behind(data[end:], inside, room)


def _profile(text: bytes) -> bytes | None:
    """The data of a camera in hexadecimal: so ImageMagick writes them when it makes a PNG."""
    told = _PROFILE.fullmatch(text)
    return None if told is None else bytes.fromhex(told[1].decode())


def _camera(inside: tuple[str, ...], data: bytes) -> Iterator[Part]:
    yield replace(
        _picture(inside, data, _has_place(data.removeprefix(b"Exif\0\0"))), is_picture=False
    )


_PROFILE: Final = re.compile(rb"\s*[\w-]+\s+\d+\s+((?:[0-9a-fA-F]{2}\s*)+)")


def _chunks(data: bytes) -> tuple[list[tuple[bytes, bytes]], int]:
    """And where the picture ends."""
    found, at = list[tuple[bytes, bytes]](), 8
    while at + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[at : at + 8])
        found.append((kind, data[at + 8 : at + 8 + size]))
        at += size + 12
        if kind == b"IEND":
            break
    return found, at


def _jpeg(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    kept, has_place, at = list[bytes](), False, 2
    while at + 2 <= len(data) and data[at] == 0xFF:
        kind = data[at + 1]
        if kind == 0xD9:
            at += 2
            # Phones put a second picture behind the first one.
            if not (rest := data[at:].lstrip(b"\0")).startswith(b"\xff\xd8\xff"):
                break
            at = len(data) - len(rest) + 2
            continue
        if at + 4 > len(data):
            break
        size = struct.unpack(">H", data[at + 2 : at + 4])[0]
        body = data[at + 4 : at + 2 + size]
        kept.append(body)
        if kind == 0xE1 and body.startswith(b"Exif\0\0"):
            has_place = has_place or _has_place(body[6:])
        at += 2 + size
        if kind == 0xDA:
            end = _AFTER_PIXELS.search(data, at)
            at = end.start() if end else len(data)
    yield _picture(inside, b"\n".join(kept), has_place)
    yield from _behind(data[at:], inside, room)


# In the pixels such a byte is followed by a zero or by the number of a part.
_AFTER_PIXELS: Final = re.compile(rb"\xff[^\x00\xd0-\xd7\xff]")


def _gif(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    yield _picture(inside, data)


def _webp(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    end = 8 + struct.unpack("<I", data[4:8])[0]
    at, kept, has_place = 12, list[bytes](), False
    while at + 8 <= min(len(data), end):
        kind, size = struct.unpack("<4sI", data[at : at + 8])
        body = data[at + 8 : at + 8 + size]
        if kind not in (b"VP8 ", b"VP8L", b"ANMF", b"ALPH"):
            kept.append(body)
        if kind == b"EXIF":
            has_place = _has_place(body.removeprefix(b"Exif\0\0"))
        at += 8 + size + size % 2
    yield _picture(inside, b"\n".join(kept), has_place)
    yield from _behind(data[max(at, end) :], inside, room)


def _tiff(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    """Also what many cameras write as a raw picture."""
    yield _picture(inside, data, _has_place(data))


def _bitmap(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    yield _picture(inside, data)


def _film(_: bytes, inside: tuple[str, ...], __: _Room) -> Iterator[Part]:
    yield Part(inside, closed="it is a film, a recording or a photo of a phone")


def _recording(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    yield _picture(inside, data)


# ---------- fonts ----------


def _woff(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    """Every table is packed on its own, and one of them says who has made it. So does the text
    behind them."""
    count = struct.unpack(">H", data[12:14])[0]
    more, more_size, _, own, own_size = struct.unpack(">5I", data[24:44])
    kept = [data[own : own + own_size]]
    places = [
        struct.unpack(">4sIII", data[44 + 20 * number : 60 + 20 * number])
        for number in range(count)
    ]
    for _, at, size, whole in [*places, (b"", more, more_size, more_size + 1)]:
        room.entry()
        body = data[at : at + size]
        if body and size < whole:
            body = room.read(partial(zlib.decompressobj().decompress, body))
        kept.append(body)
    yield Part(inside, data=b"\n".join(kept))


# ---------- which it is ----------


def _has_place(exif: bytes) -> bool:
    """A camera writes where it was into a list of its own (tag 0x8825)."""
    order = {b"II": "<", b"MM": ">"}.get(exif[:2])
    if order is None or len(exif) < 8:
        return False
    at = struct.unpack(f"{order}I", exif[4:8])[0]
    if at + 2 > len(exif):
        return False
    count = struct.unpack(f"{order}H", exif[at : at + 2])[0]
    tags = (exif[at + 2 + 12 * one : at + 4 + 12 * one] for one in range(count))
    return any(len(tag) == 2 and struct.unpack(f"{order}H", tag)[0] == 0x8825 for tag in tags)


def _is_tar(data: bytes) -> bool:
    return data[257:262] == b"ustar"


def _is_riff(*kinds: bytes) -> Callable[[bytes], bool]:
    return lambda data: data[:4] in (b"RIFF", b"FORM") and data[8:12] in kinds


def _is_film(data: bytes) -> bool:
    return data[4:8] == b"ftyp"


def _is_bitmap(data: bytes) -> bool:
    return data[:2] == b"BM" and data[2:6] == struct.pack("<I", len(data))


def _begins(*starts: bytes) -> Callable[[bytes], bool]:
    return lambda data: data.startswith(starts)


_Opens = Callable[[bytes, tuple[str, ...], _Room], Iterator[Part]]
_KINDS: Final[tuple[tuple[Callable[[bytes], bool], _Opens], ...]] = (
    # A program can have an archive behind it, and then only the end says so.
    (lambda data: data[:4] != b"%PDF" and zipfile.is_zipfile(io.BytesIO(data)), _zip),
    (_is_tar, _tar),
    (_begins(b"\x1f\x8b"), _gzip),
    (_begins(b"SQLite format 3\0"), _database),
    (_begins(b"BZh"), _bz2),
    (_begins(b"\xfd7zXZ"), _xz),
    (_begins(b"\x89PNG\r\n\x1a\n"), _png),
    (_begins(b"\xff\xd8\xff"), _jpeg),
    (_begins(b"GIF87a", b"GIF89a"), _gif),
    (_is_riff(b"WEBP"), _webp),
    (_begins(b"II*\0", b"MM\0*"), _tiff),
    (_begins(b"8BPS\0"), _bitmap),
    (_is_bitmap, _bitmap),
    (_is_riff(b"WAVE", b"AIFF", b"AIFC"), _recording),
    (_is_film, _film),
    (_begins(b"wOFF"), _woff),
)
