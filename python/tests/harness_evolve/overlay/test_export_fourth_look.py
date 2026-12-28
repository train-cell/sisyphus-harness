"""What the fourth look at the export has found (plan §10.8 "Where the PR goes", gate M5: "seeded
personal data never reaches a public bundle"). Every test here was red once but the ones that say
"is left alone" and `test_a_name_is_found_wherever_a_long_line_is_cut`. Nobody here is a real
person."""

from __future__ import annotations

import base64
import gzip
import io
import random
import struct
import tarfile
import time
import zlib
from collections.abc import Callable

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import LISTED, Person
from tests.harness_evolve.overlay.test_forms import (
    CODE,
    HIDDEN,
    NAME,
    POLICY,
    STORED,
    chunk,
    found,
    png,
    zipped,
)

WORDS = {NAME: FULL_NAME}
SHORT_ONES = {"Λύρα": LISTED, "ΝΤ": LISTED}
# What stands between the names in the program of a page that a tool has made small.
SMALL = 'function(e,t){return e.x=t<n&&r>10?a*b:"c%d",i[1]=\'q\',"\\u0041\\n&lt;b>"}var z=10*k;'
# In processor seconds: how busy the computer is does not count.
QUICK_S = 30.0


def looked(data: str | bytes, words: dict[str, str] = WORDS, path: str = "docs/x") -> list[Found]:
    """stands in: the kernel, which alone knows the stored secrets, as in `test_forms.py`."""
    reader = Reader(POLICY, Person(dict(words)), (), lambda one: one.replace(STORED, "[redacted]"))
    whole = data if isinstance(data, bytes) else data.encode()
    return [*reader.name(path), *reader.file(path, whole)]


def font(size: int, inside: bytes = b"") -> bytes:
    """The drawings of a font: many small numbers, and by chance every sign that means something."""
    made = random.Random(7)
    often = [24 if one < 8 else 4 if 32 <= one < 127 else 1 for one in range(256)]
    drawn = bytes(made.choices(range(256), weights=often, k=size))
    return b"\0\1\0\0\0" + drawn[: size // 2] + b"\0" + inside + b"\0" + drawn[size // 2 :]


# ---------- what is large ----------


def test_a_font_is_read_soon_and_to_its_end() -> None:
    """One of 755 KB took 25 seconds and counted as unreadable in the end: "written in too many
    ways". So the person had to let it out, and with it whatever is in it."""
    begun = time.process_time()
    assert looked(font(750_000)) == []
    assert time.process_time() - begun < QUICK_S


@pytest.mark.parametrize("letters", ["utf-8", "utf-16-be", "utf-16-le", "mac-greek", "cp1253"])
def test_a_name_in_a_font_is_found(letters: str) -> None:
    assert "your full name" in {one.kind for one in looked(font(60_000, NAME.encode(letters)))}


@pytest.mark.parametrize("way", ["in an address, twice", "in base64", "in JSON", "in wide letters"])
def test_a_name_in_a_font_is_found_in_other_forms(way: str) -> None:
    hits = {one.kind for one in looked(font(60_000, HIDDEN[way].encode()))}
    assert "your full name" in hits


def test_a_program_on_one_long_line_is_read_soon_and_to_its_end() -> None:
    """One of 280 KB took 92 seconds and counted as unreadable, and one of 650 KB more than ten
    minutes."""
    begun = time.process_time()
    assert looked(SMALL * 1500) == []
    assert time.process_time() - begun < QUICK_S


@pytest.mark.parametrize(
    "way",
    ["as it is", "in an address, twice", "in HTML", "in JavaScript", "in base64",
     "in base64 of an address", "in the other header of a mail", "a stored secret in HTML"],
)  # fmt: skip
@pytest.mark.parametrize("filler", [SMALL, "&amp;abc%20def;gh=ij+kl/mn-op_qr.st:uv\\t"])
def test_a_name_is_found_wherever_a_long_line_is_cut(way: str, filler: str) -> None:
    text = HIDDEN[way]
    rules = {one.rule for one in found(text)}
    # The first piece ends behind 2,000 letters, and the second one begins 600 before that.
    before, after = filler * 60, filler * 8
    missed = [
        at
        for at in range(1250, 2150, 90)
        if not rules <= {one.rule for one in found(f"{before[:at]} {text} {after}")}
    ]
    assert missed == []


@pytest.mark.parametrize("space", [" ", ", "])
def test_two_words_of_the_list_are_found_when_a_piece_ends_between_them(space: str) -> None:
    """Neither of them says anything alone, and in HTML only a piece is read, never the line."""
    first, second = ("".join(f"&#{ord(one)};" for one in word) for word in ("Γεράκι", "Θάλασσα"))
    words = {"Γεράκι Θάλασσα": LISTED}
    lengths = range(1995 - len(first), 2005, 3)
    missed = [
        length
        for length in lengths
        if not looked(f"{'x' * length}({first}{space}{second}) {SMALL * 8}", words)
    ]
    assert missed == []


def test_a_name_over_the_long_tags_of_a_document_is_found() -> None:
    """A text program writes the look of each piece before it, also in the middle of a word."""
    look = '</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/></w:rPr><w:t>' * 40
    line = f"<w:t>x</w:t>{'<w:p/>' * 400}<w:t>Παπαδό{look}πουλος</w:t>"
    assert len(look) > 2_000
    assert [one.kind for one in looked(line)] == ["your full name"]


# ---------- what nobody had read ----------


def tarred(name: str, data: bytes) -> bytes:
    held = io.BytesIO()
    with tarfile.open(fileobj=held, mode="w") as archive:
        entry = tarfile.TarInfo(name)
        entry.size = len(data)
        archive.addfile(entry, io.BytesIO(data))
    return held.getvalue()


def member(data: bytes, name: bytes = b"", extra: bytes = b"") -> bytes:
    """One part of a gzip, with what a program can write before it."""
    flags = (8 if name else 0) | (4 if extra else 0)
    head = b"\x1f\x8b\x08" + bytes([flags]) + b"\0" * 6
    head += struct.pack("<H", len(extra)) + extra if extra else b""
    return head + (name + b"\0" if name else b"") + gzip.compress(data)[10:]


def without_a_list(data: bytes) -> bytes:
    """The files of a zip, before another one that does not name them."""
    return data[: data.index(b"PK\1\2")]


PRIVATE = NAME.encode()
# Long also when it is packed.
NUMBERS = b" ".join(b"%d" % (one * 7919 % 10007) for one in range(1500))
UNSEEN: dict[str, Callable[[], bytes]] = {
    "behind a tar": lambda: tarred("a", b"x") + PRIVATE,
    "in a second tar behind the first": lambda: tarred("a", b"x") + tarred("b", PRIVATE),
    "in the name of a second gzip": lambda: member(NUMBERS) + member(b"x", b"papadopoulos.log"),
    "behind a long head of a gzip": lambda: member(b"x", b"papadopoulos.log", b"\0" * 2000),
}


@pytest.mark.parametrize("makes", UNSEEN.values(), ids=UNSEEN)
def test_what_stands_behind_the_first_part_of_an_archive_is_read(
    makes: Callable[[], bytes],
) -> None:
    hits = looked(makes())
    assert {one.kind for one in hits} == {"your full name"}


# ruff: noqa: E501
CLOSED: dict[str, Callable[[], str | bytes]] = {
    "a package with an archive in it": lambda: b"!<arch>\ndata.tar.gz `\n" + gzip.compress(PRIVATE) + CODE,
    "a font with a packed drawing": lambda: font(9000, gzip.compress(PRIVATE, mtime=0)),
    "a PDF behind something": lambda: b"x\n%PDF-1.7\n\0\1\2" + zlib.compress(PRIVATE) + CODE,
    "a zip with a file that its list does not name": lambda: without_a_list(zipped("a", b"x" * 99)) + zipped("b", b"y"),
    "a patch for a file that is no text": lambda: "GIT binary patch\nliteral 9\n" + base64.b85encode(zlib.compress(PRIVATE)).decode(),
}  # fmt: skip


@pytest.mark.parametrize("makes", CLOSED.values(), ids=CLOSED)
def test_something_packed_in_the_middle_of_a_file_is_named(
    makes: Callable[[], str | bytes],
) -> None:
    assert "unreadable" in {one.rule for one in looked(makes())}


def test_two_logs_that_were_packed_one_after_the_other_are_left_alone() -> None:
    assert looked(member(b"one\n", b"a.log") + member(b"two\n", b"b.log")) == []
    assert looked(tarred("a", b"x") + tarred("b", b"y")) == []


def test_a_short_word_of_the_list_is_found_in_a_picture_and_in_a_program() -> None:
    """The guide says that a short word of the own list is looked for. In a file that is no text it
    was not. One of two letters is in every picture by chance."""
    kind = "a word of your list"
    picture = png(chunk(b"tEXt", b"Author\0Lyra"))
    assert [one.kind for one in looked(picture, SHORT_ONES)] == [kind]
    for letters in ("utf-8", "utf-16-le"):
        data = b"\x7fELF" + CODE + b"\0\0" + "Λύρα".encode(letters) + b"\0\0" + CODE
        assert [one.kind for one in looked(data, SHORT_ONES)] == [kind], letters
    assert looked(b"\x7fELF" + CODE + b"\0NT\0polyrambda\0" + CODE, SHORT_ONES) == []


@pytest.mark.parametrize("said", [STORED, base64.b64encode(f"user:{STORED}".encode()).decode()])
def test_a_stored_secret_is_found_where_there_are_no_lines(said: str) -> None:
    """In a program, a picture, the name of a file and a link it was looked for, and the yes of the
    kernel was read as a no: it had the number 0. The name was shown too."""
    program = b"\x7fELF" + CODE + b"\0Basic " + said.encode() + b"\0" + CODE
    assert [one.rule for one in looked(program)] == ["stored-secret"]
    assert [one.rule for one in looked(png(chunk(b"tEXt", b"a\0" + said.encode())))] == [
        "stored-secret"
    ]
    [hit] = looked("x", path=f"docs/{said}.md")
    assert (hit.path, hit.rule) == ("docs/•••", "stored-secret")
    kernel = Reader(POLICY, Person({}), (), lambda one: one.replace(STORED, "[redacted]"))
    assert [one.rule for one in kernel.link("a", said)] == ["stored-secret"]


# ---------- names, folders and numbers ----------


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Ελένη Μιχαηλίδου", "h Mixahlidou"),
        ("Σάββας Καραγεώργου", "by Karayeorgou"),
        ("Σάββας Καραγεώργου", "Savvas Karageorgou"),
        ("Ανδρέας Δημητρίου", "A. Dhimitriou"),
        ("Dhimitri Andreadhis", "ο Ανδρεάδης"),
        (NAME, "Papadhopoulos"),
    ],
)
def test_a_name_is_found_as_people_and_passports_write_it(name: str, text: str) -> None:
    assert [one.kind for one in looked(text, {name: FULL_NAME})] == ["your full name"]


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Σάββας Καραγεώργου", "yes, a year and an eye"),
        ("Ανδρέας Δημητρίου", "adhere to the dhimmi"),
        ("Ελένη Μιχαηλίδου", "mix a hlid"),
    ],
)
def test_a_word_with_the_same_letters_is_left_alone(name: str, text: str) -> None:
    assert looked(text, {name: FULL_NAME}) == []


@pytest.mark.parametrize(
    "path",
    ["\\\\box\\Us" + "ers\\maria\\x", "\\\\\\\\wsl$\\\\Ubuntu\\\\ho" + "me\\\\maria\\\\x"],
)
def test_the_folder_of_a_person_on_another_computer_is_found(path: str) -> None:
    assert [one.rule for one in looked(path)] == ["home-path"]
    assert looked(path.replace("maria", "example")) == []


def test_a_phone_with_points_is_found() -> None:
    assert [one.rule for one in looked("2310." + "123." + "456")] == ["phone"]
    assert looked("version 2310.123.4567 and 12310.123.456") == []
