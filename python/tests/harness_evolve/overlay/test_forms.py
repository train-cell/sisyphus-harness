"""What a person writes, or a tool writes for them, is found in every form (plan §10.8 "Where the PR
goes", card M5.5: "Planted names, paths, emails and keys in Greek and Latin text never pass")."""

from __future__ import annotations

import base64
import bz2
import gzip
import io
import json
import lzma
import struct
import tarfile
import urllib.parse
import zipfile
import zlib
from collections.abc import Callable

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import LISTED, MAIL, NOTE, PROJECT, Allowed, Person
from scan_private import Policy
from tests.harness_protocol.client_support import REPO_ROOT

NAME = "Γιάννης Παπαδόπουλος"
POLICY = Policy.load(REPO_ROOT / "policy/private-scan.toml")
WORDS = {
    NAME: FULL_NAME,
    "giannis": "login name",
    "g.papadopoulos@" + "acme-labs.gr": MAIL,
    "Έργο Αθηνά": PROJECT,
    "πελάτες/ΑΦΟΙ Λάμπρου": PROJECT,
    "Τι μου είπε ο γιατρός": NOTE,
    "Zeta": LISTED,
}
STORED = "correct horse battery"
KEY = "sk-proj-" + "Abcdefghij0123456789Abcdefghij0123"


def reader(*allow: Allowed) -> Reader:
    """stands in: the kernel, which alone knows the stored secrets. `test_export.py` asks the real
    one."""
    return Reader(
        POLICY, Person(dict(WORDS)), allow, lambda text: text.replace(STORED, "[redacted]")
    )


def found(text: str | bytes, name: str = "docs/x.md") -> list[Found]:
    return list(reader().file(name, text if isinstance(text, bytes) else text.encode()))


def b64(text: str | bytes) -> str:
    return base64.b64encode(text if isinstance(text, bytes) else text.encode()).decode()


# ruff: noqa: E501
HIDDEN = {
    "as it is": NAME,
    "in capitals and without accents": "ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΑΝΝΗΣ",
    "in another case": "το βιβλίο της Παπαδοπούλου",
    "in Latin letters": "Giannis Papadopoulos",
    "in other Latin letters": "Yannis Papadopulos",
    "in a name of a program": "const giannis_config = 1;",
    "across a line end": "# του Γιάννη Παπαδο-\n# πούλου",
    "across a line end, in two texts": 'x = "Γιάννης "\\\n    "Παπαδόπουλος"',
    "with a letter that nobody sees": "Παπαδό\u200bπουλος",
    "with soft hyphens": "Pa\u00adpa\u00addo\u00adpoulos",
    "with one from right to left": "Παπα\u202eδόπουλος",
    "with a Cyrillic letter": "P\u0430padopoulos",
    "with Latin letters in a Greek name": "Παπαδόπoυλoς",
    "with digits for letters": "P4padop0ulos",
    "in wide letters": "Ｐａｐａｄｏｐｏｕｌｏｓ",
    "in letters of mathematics": "𝐏𝐚𝐩𝐚𝐝𝐨𝐩𝐨𝐮𝐥𝐨𝐬",
    "with accents of their own": "Παπαδο\u0301πουλος",
    "in an address": f"https://example.org/?q={urllib.parse.quote(NAME)}",
    "in an address, twice": urllib.parse.quote(urllib.parse.quote(NAME)),
    "in HTML": "".join(f"&#{ord(one)};" for one in NAME),
    "in HTML with names": "&Pi;&alpha;&pi;&alpha;&delta;&#972;&pi;&omicron;&upsilon;&lambda;&omicron;&sigmaf;",
    "in JSON": json.dumps({"by": NAME}),
    "in bytes of Python": "".join(f"\\x{one:02x}" for one in NAME.encode()),
    "in bytes of C": "".join(f"\\{one:03o}" for one in NAME.encode()),
    "in JavaScript": "".join(f"\\u{{{ord(one):x}}}" for one in NAME),
    "in base64": f'"data": "{b64(NAME)}"',
    "in base64 for addresses": base64.urlsafe_b64encode(f"??>>{NAME}".encode()).decode(),
    "in base64 over many lines": "\n".join(
        b64("κείμενο " * 9 + NAME)[at : at + 60] for at in range(0, 400, 60)
    ),
    "in base64 of an address": b64(urllib.parse.quote(NAME)),
    "in hex": NAME.encode().hex(),
    "in the header of a mail": f"=?utf-8?b?{b64(NAME)}?=",
    "in the other header of a mail": "=?utf-8?q?"
    + "".join(f"={one:02X}" for one in NAME.encode())
    + "?=",
    "the address": "g.papadopoulos@" + "acme-labs.gr",
    "the address across a line end": "g.papadopoulos@\nacme-labs.gr",
    "the address of somebody else": "maria@" + "acme-labs.gr",
    "a folder": "/Us" + "ers/maria/notes",
    "a folder in an address": "file%3A%2F%2F%2FUs" + "ers%2Fmaria%2Fnotes",
    "a folder in JSON": "\\/Us" + "ers\\/maria\\/notes",
    "a folder of Windows in JSON": "C:\\\\Us" + "ers\\\\maria\\\\notes",
    "a phone": "+30 " + "691 " + "234 5678",
    "a phone in wide digits": "＋３０ ６９１ ２３４ ５６７８",
    "a phone across a line end": "+30 " + "691\n234 5678",
    "a project": "ergo-athina",
    "the way to a project": "πελάτες/αφοι-λαμπρου/app",
    "the title of a note": "τι μου ειπε ο γιατρος",
    "a short word of the list": "zeta",
    "a key": f'key = "{KEY}"',
    "a key in base64": b64(f"x {KEY}"),
    "a key across a line end": f'"{KEY[:20]}" +\n  "{KEY[20:]}"',
    "a stored secret": f"it is {STORED}!",
    "a stored secret in HTML": STORED.replace(" ", "&#32;"),
}


@pytest.mark.parametrize("text", HIDDEN.values(), ids=HIDDEN)
def test_every_hidden_word_is_found_and_never_said(text: str) -> None:
    before = "μια γραμμή\n\n"
    hits = found(before + text + "\n\nάλλη γραμμή\n")
    assert hits, "it would have left"
    last = 3 + text.count("\n")
    assert {one.line for one in hits} <= set(range(3, last + 1))
    said = json.dumps([[one.path, one.kind, one.how] for one in hits], ensure_ascii=False)
    for word in (*WORDS, STORED, KEY, "maria", "papadop", "691"):
        assert word.casefold() not in said.casefold()


HARMLESS = [
    "γιαννιώτικα και παπάδες",
    "The Ioannina office",
    "a zetabyte is large",
    "Έργο και Αθηνά-ϊκά",
    "projects/of/somebody",
    "alice@example.org",
    "/Us" + "ers/example/project",
    "/home/user/project",
    "+1 555 555 0100",
    "version 2.10.691",
    "6912345678901234567890",
    "sha256-" + b64(bytes(range(7, 39))),
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0ba9c8d3e1f0a2b4c6d8e0",
    "integrity sha512-" + b64(bytes(range(64))),
    "%d of %s, 50%, 100%25",
    "&amp; &lt;tag&gt; &nbsp;",
    "\\n\\t\\\\ \\d+ [^\\W_]",
    "url('data:image/svg+xml;utf8,<svg/>')",
    "@pytest.mark.parametrize",
    "const a = 0x1f, b = 0b1010;",
    "x = 1\n@property\ndef y(self): ...",
    "+30\n30 60 90\n120 150",
    "Привет, мир",
    "今日は",
    "Ａ１ Ｂ２",
    "l33t h4x0r",
    "τον είδα",
    "ο γιατρός μου είπε τι",
    "00 11 22 33 44 55 66 77 88 99",
    "git@example.com:project/x.git",
    "password = os.environ['PASSWORD']",
    "ΑΦΜ και ΔΟΥ",
]


@pytest.mark.parametrize("text", HARMLESS)
def test_what_belongs_to_nobody_is_left_alone(text: str) -> None:
    assert found(text) == []


def zipped(name: str, data: bytes, **more: bytes) -> bytes:
    held = io.BytesIO()
    with zipfile.ZipFile(held, "w", zipfile.ZIP_DEFLATED) as archive:
        entry = zipfile.ZipInfo(name)
        entry.comment = more.get("entry", b"")
        archive.writestr(entry, data)
        archive.comment = more.get("comment", b"")
    return held.getvalue()


def tarred(name: str, data: bytes, owner: str = "") -> bytes:
    held = io.BytesIO()
    with tarfile.open(fileobj=held, mode="w:gz") as archive:
        entry = tarfile.TarInfo(name)
        entry.size, entry.uname = len(data), owner
        archive.addfile(entry, io.BytesIO(data))
    return held.getvalue()


def chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def png(*more: bytes, after: bytes = b"") -> bytes:
    head = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    pixels = chunk(b"IDAT", zlib.compress(b"\0\0"))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", head)
        + b"".join(more)
        + pixels
        + chunk(b"IEND", b"")
        + after
    )


def exif(tag: int) -> bytes:
    return b"II*\0" + struct.pack("<IHHHII", 8, 1, tag, 4, 1, 26) + b"\0" * 8


def jpeg(*more: bytes) -> bytes:
    parts = b"".join(b"\xff" + one[:1] + struct.pack(">H", len(one) + 1) + one[1:] for one in more)
    return b"\xff\xd8" + parts + b"\xff\xda\0\x02" + b"\x11\x22" * 9 + b"\xff\xd9"


INSIDE = NAME.encode()
CODE = bytes([0, 0x90, 0xFF, 0x25, 1, 2, 3, 0, 0x48, 0x89, 0xE5, 0]) * 99
PACKED: dict[str, Callable[[], bytes]] = {
    "in a zip": lambda: zipped("a.txt", INSIDE),
    "in the name of an entry": lambda: zipped("papadopoulos.txt", b"x"),
    "in the comment of an entry": lambda: zipped("a.txt", b"x", entry=INSIDE),
    "in the comment of a zip": lambda: zipped("a.txt", b"x", comment=INSIDE),
    "behind a zip": lambda: zipped("a.txt", b"x") + b"\0" * 9 + INSIDE,
    "in a zip in a zip": lambda: zipped("a.zip", zipped("b.docx", zipped("c.xml", INSIDE))),
    "in a tar": lambda: tarred("a.txt", INSIDE),
    "in the owner of a file in a tar": lambda: tarred("a.txt", b"x", owner="giannis"),
    "in a gzip": lambda: gzip.compress(INSIDE),
    "in the name in a gzip": lambda: b"\x1f\x8b\x08\x08" + b"\0" * 6 + b"giannis.txt\0" + gzip.compress(b"x")[10:],
    "in a bzip2": lambda: bz2.compress(INSIDE),
    "in an xz": lambda: lzma.compress(INSIDE),
    "in the text of a picture": lambda: png(chunk(b"tEXt", b"Author\0Giannis Papadopoulos")),
    "in the packed text of a picture": lambda: png(chunk(b"zTXt", b"Author\0\0" + zlib.compress(b"Papadopoulos"))),
    "in the other packed text": lambda: png(chunk(b"iTXt", b"Author\0\1\0\0\0" + zlib.compress(INSIDE))),
    "behind a picture": lambda: png(after=INSIDE),
    "in the note of a photo": lambda: jpeg(b"\xfe" + INSIDE),
    "in the XMP of a photo": lambda: jpeg(b"\xe1http://ns.adobe.com/xap/1.0/\0<dc:creator>Papadopoulos</dc:creator>"),
    "behind a photo": lambda: jpeg() + INSIDE,
    "in a program": lambda: b"\x7fELF" + CODE + INSIDE + CODE,
    "in a program of Windows": lambda: b"MZ" + CODE + NAME.encode("utf-16-le") + CODE,
    "in an old encoding": lambda: b"\x7fELF" + CODE + NAME.encode("cp1253") + CODE,
    "in a text of Windows": lambda: b"\xff\xfe" + NAME.encode("utf-16-le"),
    "a picture in a page": lambda: f'<img src="data:image/png;base64,{b64(png(chunk(b"tEXt", b"Author" + bytes(1) + INSIDE)))}">'.encode(),
}  # fmt: skip


@pytest.mark.parametrize("makes", PACKED.values(), ids=PACKED)
def test_a_word_in_a_packed_or_binary_file_is_found(makes: Callable[[], bytes]) -> None:
    hits = found(makes(), "assets/a.bin")
    assert any(one.rule == "owner-data" for one in hits), hits
    assert "papadop" not in json.dumps([[one.path, one.kind] for one in hits]).casefold()


def locked() -> bytes:
    data = bytearray(zipped("a.txt", b"x"))
    data[6] |= 1
    data[data.index(b"PK\1\2") + 8] |= 1
    return bytes(data)


def chance() -> bytes:
    state, data = 1, bytearray()
    while len(data) < 8192:
        state = (state * 48271) % 2147483647
        data.append(state >> 16 & 0xFF)
    return bytes(data)


CLOSED: dict[str, Callable[[], bytes]] = {
    "an encrypted zip": locked,
    "a damaged zip": lambda: zipped("a.txt", b"text " * 99)[:-60] + zipped("b.txt", b"x")[-60:],
    "a 7z": lambda: b"7z\xbc\xaf\x27\x1c" + b"\0" * 99,
    "a rar": lambda: b"Rar!\x1a\x07\x01\0" + b"\0" * 99,
    "a PDF": lambda: b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n" + b"\0" * 99,
    "something encrypted": chance,
    "archives in each other": lambda: zipped("5", zipped("4", zipped("3", zipped("2", zipped("1", zipped("0", b"x")))))),
    "a small one that stands for gigabytes": lambda: gzip.compress(bytes(9 << 20)),
    "a file that is too large": lambda: b"a\n" * (5 << 20),
}  # fmt: skip


@pytest.mark.parametrize("makes", CLOSED.values(), ids=CLOSED)
def test_what_nobody_can_read_counts_as_found(makes: Callable[[], bytes]) -> None:
    assert "unreadable" in {one.rule for one in found(makes(), "assets/a.bin")}


@pytest.mark.parametrize("big", [False, True])
def test_the_place_of_a_photo_is_found(big: bool) -> None:
    where = exif(0x8825)
    if big:
        where = b"MM\0*" + struct.pack(">IHHHII", 8, 1, 0x8825, 4, 1, 26) + b"\0" * 8
    [hit] = found(jpeg(b"\xe1Exif\0\0" + where), "a.jpg")
    assert hit.rule == "place-of-a-picture"
    [hit] = found(png(chunk(b"eXIf", where)), "a.png")
    assert hit.rule == "place-of-a-picture"
    # What the picture shows nobody has read, so it is named for the person to look at.
    looks = reader()
    assert list(looks.file("a.jpg", jpeg(b"\xe1Exif\0\0" + exif(0x0110)))) == []
    assert list(looks.file("b.png", png())) == []
    assert looks.pictures == ["a.jpg", "b.png"]


def test_a_notebook_is_read_with_its_outputs() -> None:
    cell = {
        "source": ["x = 1\n"],
        "outputs": [{"data": {"image/png": b64(png(chunk(b"tEXt", b"By\0Papadopoulos")))}}],
    }
    [hit] = found(json.dumps({"cells": [cell]}, indent=1), "a.ipynb")
    assert (hit.rule, hit.path.startswith("a.ipynb:")) == ("owner-data", True)


def test_a_line_that_is_public_already_is_no_finding() -> None:
    before = f"by {NAME}\nmail maria@" + "acme-labs.gr\n"
    look = reader()
    assert list(look.file("AUTHORS", (before + "new line\n").encode(), before.encode())) == []
    [hit] = look.file("AUTHORS", (before + "and Papadopoulos\n").encode(), before.encode())
    assert hit.line == 3


def test_the_names_of_files_and_links_are_read_and_not_said() -> None:
    look = reader()
    [hit] = look.name("docs/Παπαδόπουλος/notes.md")
    assert hit.path == "docs/•••/notes.md"
    assert [one.rule for one in look.name("deploy/.env")] == ["private-file"]
    rules = {one.rule for one in look.link("docs/a", "/Us" + "ers/maria/x")}
    assert rules == {"home-path", "outside-link"}
    assert [one.rule for one in look.link("docs/a", "../../x")] == ["outside-link"]
    assert list(look.link("docs/a", "../README.md")) == []


def test_an_exception_of_the_person_is_kept_and_said_with_its_reason() -> None:
    look = reader(
        Allowed("owner-data", "docs/**", "το βιβλίο είναι δημόσιο"),
        Allowed("stored-secret", "**", "x"),
    )
    [hit] = look.file("docs/book.md", "Παπαδόπουλος".encode())
    assert hit.allowed == "το βιβλίο είναι δημόσιο"
    [hit] = look.file("src/book.md", b"Papadopoulos")
    assert hit.allowed is None
    # Nobody gives a reason for a password.
    [hit] = look.file("docs/other.md", STORED.encode())
    assert (hit.rule, hit.allowed) == ("stored-secret", None)


def test_a_long_line_and_a_large_file_do_not_take_for_ever() -> None:
    import time

    begun = time.monotonic()
    assert found("x = [" + "1234567, 'a/b_c', \\u0041 " * 20_000 + "]") == []
    assert found("one line of code; // with a comment\n" * 20_000) == []
    assert time.monotonic() - begun < 60
