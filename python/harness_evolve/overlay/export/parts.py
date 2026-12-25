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
import struct
import tarfile
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial
from typing import Final

from harness_dev.repo import decode_text

LARGEST: Final = 8 << 20
_MOST_BYTES: Final = 64 << 20
_MOST_ENTRIES: Final = 2000
_DEEPEST: Final = 4
_PICTURES: Final = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")
# Formats whose bytes look like chance and that keep nothing about a person except as plain text,
# which is looked for in every binary file.
_DENSE: Final = (b"wOFF", b"wOF2", b"OggS", b"fLaC", b"ID3", b"\xff\xfb", b"\x00asm")
_PACKED: Final = {
    b"7z\xbc\xaf\x27\x1c": "a 7z archive",
    b"Rar!\x1a\x07": "a rar archive",
    b"\x28\xb5\x2f\xfd": "a zstd archive",
    b"\x04\x22\x4d\x18": "an lz4 archive",
    b"xar!": "a macOS package",
    b"MSCF": "a cab archive",
    b"\x1f\x9d": "a compressed file of an old kind",
    b"LZIP": "an lzip archive",
    b"%PDF": "a PDF",
    b"age-encryption.org": "an encrypted file",
    b"Salted__": "an encrypted file",
    b"\xd0\xcf\x11\xe0": "a document of an old office program",
}
_CHANCE: Final = 7.3


@dataclass(frozen=True, slots=True)
class Part:
    # The names on the way into it. Empty: the file itself.
    inside: tuple[str, ...]
    text: str | None = None
    data: bytes | None = None
    # Why nobody can read it.
    closed: str | None = None
    is_picture: bool = False
    # The place on which a picture was taken stands in it.
    has_place: bool = False


class _Closed(Exception):
    pass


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


def is_text(data: bytes) -> bool:
    return decode_text(data) is not None


def packed_or_picture(data: bytes) -> bool:
    """Something that has to be opened to be read."""
    return data.startswith((*_PICTURES, *_PACKED, b"PK\x03\x04", b"\x1f\x8b", b"BZh", b"\xfd7zXZ"))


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
    except (zipfile.BadZipFile, tarfile.TarError, lzma.LZMAError, zlib.error, struct.error) as why:
        yield Part(inside, closed=f"it is damaged ({type(why).__name__})")
        return
    except (OSError, EOFError, ValueError, NotImplementedError, RuntimeError) as why:
        yield Part(inside, closed=f"it cannot be opened ({type(why).__name__})")
        return
    if (text := decode_text(data)) is not None:
        yield Part(inside, text=text)
        return
    kind = next((kind for start, kind in _PACKED.items() if data.startswith(start)), None)
    if kind is None and not data.startswith(_DENSE) and _looks_like_chance(data):
        kind = "something packed or encrypted"
    if kind is not None:
        yield Part(inside, closed=f"it is {kind}")
        return
    yield Part(inside, data=data)


def _looks_like_chance(data: bytes) -> bool:
    if len(data) < 2048:
        return False
    counts = Counter(data).values()
    return -sum(one / len(data) * math.log2(one / len(data)) for one in counts) > _CHANCE


# ---------- archives ----------


def _zip(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        # Bytes before, between and after the files, the notes and the names of who packed it.
        yield Part(inside, data=_frame(data, archive))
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
        at = max(at, begin + entry.compress_size)
    return bytes(kept + data[at:])


def _tar(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        for entry in archive:
            room.entry()
            way = (*inside, entry.name)
            said = (
                entry.name,
                entry.linkname,
                entry.uname,
                entry.gname,
                *entry.pax_headers.values(),
            )
            yield Part(way, text="\n".join(one for one in said if one))
            if entry.isreg() and (file := archive.extractfile(entry)) is not None:
                yield from _parts(room.read(file.read), way, room)


def _gzip(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    # The name of the file that was packed stands before the packed part, and a note.
    yield Part(inside, data=data[:1024])
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as file:
        yield from _parts(room.read(file.read), (*inside, "(gzip)"), room)


def _bz2(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with bz2.BZ2File(io.BytesIO(data)) as file:
        yield from _parts(room.read(file.read), (*inside, "(bzip2)"), room)


def _xz(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    with lzma.LZMAFile(io.BytesIO(data)) as file:
        yield from _parts(room.read(file.read), (*inside, "(xz)"), room)


# ---------- pictures ----------


def _png(data: bytes, inside: tuple[str, ...], room: _Room) -> Iterator[Part]:
    yield Part(inside, data=_without_pixels(data), is_picture=True)
    for kind, body in _chunks(data):
        if kind == b"eXIf":
            yield Part((*inside, "Exif"), data=body, has_place=_has_place(body))
        packed = None
        if kind in (b"zTXt", b"iCCP"):
            packed = body.partition(b"\0")[2][1:]
        elif kind == b"iTXt" and body.partition(b"\0")[2][:1] == b"\1":
            packed = body.split(b"\0", 4)[-1]
        if packed is not None:
            text = room.read(partial(zlib.decompressobj().decompress, packed))
            yield Part((*inside, kind.decode()), data=text)


def _chunks(data: bytes) -> Iterator[tuple[bytes, bytes]]:
    at = 8
    while at + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[at : at + 8])
        yield kind, data[at + 8 : at + 8 + size]
        at += size + 12


def _without_pixels(data: bytes) -> bytes:
    """The names and the texts. The pixels are packed, and in them only chance could look like
    something."""
    said = [kind + b"\0" + body for kind, body in _chunks(data) if kind not in (b"IDAT", b"fdAT")]
    size = sum(len(body) + 12 for _, body in _chunks(data)) + 8
    return b"\n".join([*said, data[size:]])


def _jpeg(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    kept, at = [], 2
    has_place = False
    while at + 4 <= len(data) and data[at] == 0xFF:
        kind, size = data[at + 1], struct.unpack(">H", data[at + 2 : at + 4])[0]
        if kind == 0xDA:
            break
        body = data[at + 4 : at + 2 + size]
        kept.append(body)
        if kind == 0xE1 and body.startswith(b"Exif\0\0"):
            has_place = has_place or _has_place(body[6:])
        at += 2 + size
    # After the end of the picture there can be another file.
    kept.append(data[data.rfind(b"\xff\xd9") + 2 :])
    yield Part(inside, data=b"\n".join(kept), is_picture=True, has_place=has_place)


def _gif(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    yield Part(inside, data=data, is_picture=True)


def _webp(data: bytes, inside: tuple[str, ...], _: _Room) -> Iterator[Part]:
    at, kept, has_place = 12, [], False
    while at + 8 <= len(data):
        kind, size = struct.unpack("<4sI", data[at : at + 8])
        body = data[at + 8 : at + 8 + size]
        if kind not in (b"VP8 ", b"VP8L", b"ANMF", b"ALPH"):
            kept.append(body)
        if kind == b"EXIF":
            has_place = _has_place(body.removeprefix(b"Exif\0\0"))
        at += 8 + size + size % 2
    yield Part(inside, data=b"\n".join(kept), is_picture=True, has_place=has_place)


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


def _is_webp(data: bytes) -> bool:
    return data[:4] == b"RIFF" and data[8:12] == b"WEBP"


def _begins(*starts: bytes) -> Callable[[bytes], bool]:
    return lambda data: data.startswith(starts)


_Opens = Callable[[bytes, tuple[str, ...], _Room], Iterator[Part]]
_KINDS: Final[tuple[tuple[Callable[[bytes], bool], _Opens], ...]] = (
    # A program can have an archive behind it, and then only the end says so.
    (lambda data: data[:4] != b"%PDF" and zipfile.is_zipfile(io.BytesIO(data)), _zip),
    (_is_tar, _tar),
    (_begins(b"\x1f\x8b"), _gzip),
    (_begins(b"BZh"), _bz2),
    (_begins(b"\xfd7zXZ"), _xz),
    (_begins(b"\x89PNG\r\n\x1a\n"), _png),
    (_begins(b"\xff\xd8\xff"), _jpeg),
    (_begins(b"GIF87a", b"GIF89a"), _gif),
    (_is_webp, _webp),
)
