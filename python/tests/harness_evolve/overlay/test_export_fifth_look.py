"""What the fifth look at the export has found (plan §10.8 "Where the PR goes", gate M5: "seeded
personal data never reaches a public bundle"). Every test here was red once but the ones that say
"is left alone". Nobody here is a real person."""

from __future__ import annotations

import base64
import binascii
import gzip
import json
import random
import struct
import zipfile
import zlib
from collections.abc import Callable
from io import BytesIO

import pytest
from harness_dev.owner_words import FULL_NAME
from harness_evolve.overlay.export.look import Found
from harness_evolve.overlay.export.parts import DAMAGED, must_be_opened
from tests.harness_evolve.overlay.test_export_fourth_look import looked
from tests.harness_evolve.overlay.test_forms import chunk, exif, jpeg, png, zipped

FAMILY, LATIN = "Χατζηθεοδώρου", "Chatzitheodorou"
NAME = f"Ευθύμιος {FAMILY}"
WORDS = {NAME: FULL_NAME}
XMP = b"\xe1http://ns.adobe.com/xap/1.0/\0<dc:creator>%s</dc:creator>" % LATIN.encode()
PLACE = b"\xe1Exif\0\0" + exif(0x8825)


def of(data: str | bytes) -> list[Found]:
    return looked(data, WORDS)


def rules(data: str | bytes) -> set[str]:
    return {one.rule for one in of(data)}


def lines_of(text: str, size: int = 76) -> list[str]:
    return [text[at : at + size] for at in range(0, len(text), size)]


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def certificate(before: int) -> bytes:
    """The bytes of a certificate, with the name `before` bytes further behind."""
    head = bytes([0x30, 0x82, 3, 0x30, 0x90, 0xFF, 0xFE, 0x81, 0x80, 0]) * 5
    return head + b"\1" * before + b"\x0c\x19" + FAMILY.encode() + head[::-1] * 9


def chance(size: int) -> bytes:
    return random.Random(5).randbytes(size)


# ---------- a file that a program has written as text, over many lines ----------


@pytest.mark.parametrize("ends", ["\n", "\r\n"], ids=["LF", "CRLF"])
def test_base64_with_its_line_ends_in_one_text_is_read(ends: str) -> None:
    """A key in JSON, and a picture in a notebook of some years ago, have a line end after every 64
    or 76 letters. The letter of `\\n` was read as one of base64, so everything behind it was
    noise: a certificate with the name in it left at every place of the name."""
    missed = []
    for before in range(0, 57, 3):
        said = ends.join(lines_of(b64(certificate(before))))
        if rules(json.dumps({"cert": said})) != {"owner-data"}:
            missed.append(before)
    assert missed == []
    letter = f"{'κείμενο ' * 9}{NAME}{' και άλλα' * 9}".encode()
    assert rules(json.dumps(json.dumps({"x": ends.join(lines_of(b64(letter)))}))) == {"owner-data"}


# ruff: noqa: E501
WRAPPED: dict[str, Callable[[bytes], str]] = {
    "a notebook": lambda data: json.dumps({"image/png": [f"{one}\n" for one in lines_of(b64(data))]}, indent=1),
    "a string of JSON": lambda data: json.dumps({"image/png": "\n".join(lines_of(b64(data)))}),
    "a page with a picture over many lines": lambda data: '<img src="data:image/png;base64,' + "\n".join(lines_of(b64(data))) + '">',
    "hexadecimal on many lines": lambda data: "\n".join(lines_of(data.hex(), 60)),
    "RTF": lambda data: "{\\rtf1{\\pict\\jpegblip{\\*\\blipuid 0a1b}" + "\n".join(lines_of(data.hex(), 128)) + "}}",
    "a table of SQL": lambda data: f"INSERT INTO files VALUES (1, X'{data.hex().upper()}');",
    "a table of MySQL": lambda data: f"INSERT INTO files VALUES (1, 0x{data.hex()});",
    "a table of Postgres": lambda data: f"1\t\\\\x{data.hex()}",
}  # fmt: skip


@pytest.mark.parametrize("wraps", WRAPPED.values(), ids=WRAPPED)
def test_a_file_that_stands_in_a_text_is_opened(wraps: Callable[[bytes], str]) -> None:
    """With hexadecimal nobody looked whether it is a file, and with line ends in it nobody saw that
    it is one. The person was not told either that something had not been read."""
    padded = chunk(b"tIME", bytes(90))
    assert rules(wraps(png(padded, chunk(b"tEXt", b"Author\0" + LATIN.encode())))) == {"owner-data"}
    assert rules(wraps(jpeg(b"\xfe" + b"x" * 90, XMP))) == {"owner-data"}
    assert rules(wraps(jpeg(b"\xfe" + b"x" * 90, PLACE))) == {"place-of-a-picture"}
    assert rules(wraps(zipped("a.xml", NAME.encode()))) == {"owner-data"}


@pytest.mark.parametrize("wraps", WRAPPED.values(), ids=WRAPPED)
def test_a_file_in_a_text_without_the_person_is_left_alone(wraps: Callable[[bytes], str]) -> None:
    """Of a file over many lines the first line alone looked like a damaged one."""
    for data in (zipped("a.xml", b"a text " * 40), gzip.compress(b"some text " * 40), png()):
        assert of(wraps(data)) == []


def test_base64_with_a_slash_in_it_is_no_damaged_file() -> None:
    """The last part of an address can be base64, so what stands between two `/` was read too. The
    first part of a packed file is no file."""
    texts = (f"a text with the number {number}".encode() for number in range(300))
    packed = [b64(gzip.compress(one, mtime=0)) for one in texts]
    assert len([one for one in packed if "/" in one]) > 9
    assert [one for one in packed if of(one)] == []


@pytest.mark.parametrize("says", [b64, bytes.hex], ids=["base64", "hexadecimal"])
def test_a_file_over_many_lines_that_is_damaged_is_named(says: Callable[[bytes], str]) -> None:
    """One line of a whole file says nothing. But when all of them together are damaged, nobody has
    read what is in there."""
    found = of("\n".join(lines_of(says(gzip.compress(chance(3000))[:-9]))))
    assert "unreadable" in {one.rule for one in found}
    assert any(one.kind.startswith(DAMAGED) for one in found)


@pytest.mark.parametrize("begins", ["1f8b080000000000", "377abcaf271c0004", "504b0506" + "00" * 9])
def test_how_a_file_begins_is_no_file(begins: str) -> None:
    """A program that knows kinds of files has their first bytes in it."""
    assert of(f'KINDS = ["{begins}", "{b64(bytes.fromhex(begins))}"]') == []


@pytest.mark.parametrize("begins", ["1f8b54", "1f9d38", "fffb52"])
@pytest.mark.parametrize("size", [32, 48, 64])
def test_a_checksum_that_begins_like_a_file_is_a_checksum(begins: str, size: int) -> None:
    """One of 12,000 does, and a list of libraries has thousands of them."""
    data = bytes.fromhex(begins) + chance(size - 3)
    assert must_be_opened(data) is False
    assert of(f'hash = "sha256:{data.hex()}"\nintegrity: sha512-{b64(data)}') == []


@pytest.mark.parametrize("says", [b64, bytes.hex], ids=["base64", "hexadecimal"])
def test_a_small_packed_text_is_opened(says: Callable[[bytes], str]) -> None:
    [found] = of(f'"{says(gzip.compress(NAME.encode()))}"')
    assert (found.rule, found.kind) == ("owner-data", "your full name")


def test_something_encrypted_in_hexadecimal_counts_as_unreadable() -> None:
    assert rules(chance(3000).hex()) == {"unreadable"}
    sums = "\n".join(chance(4096)[at : at + 32].hex() for at in range(0, 4096, 32))
    assert of(sums) == [], "a list of checksums is left alone"


@pytest.mark.parametrize("before", ["0x", "\\x", "\\\\x"])
def test_a_text_in_hexadecimal_with_its_sign_is_read(before: str) -> None:
    assert rules(f"({before}{NAME.encode().hex()})") == {"owner-data"}


# ---------- a document ----------


def snappy(data: bytes) -> bytes:
    """As the programs of Apple pack a document: what came before is only pointed at."""
    out, at, plain, seen = bytearray(), 0, bytearray(), dict[bytes, int]()

    def tell() -> None:
        for start in range(0, len(plain), 60):
            piece = plain[start : start + 60]
            out.append(len(piece) - 1 << 2)
            out.extend(piece)
        plain.clear()

    while at < len(data):
        four, back = data[at : at + 4], seen.get(data[at : at + 4])
        seen[four] = at
        if back is None or len(four) < 4:
            plain.append(data[at])
            at += 1
            continue
        size = 4
        while size < 64 and at + size < len(data) and data[at + size] == data[back + size]:
            size += 1
        tell()
        out += struct.pack("<BH", (size - 1) << 2 | 2, at - back)
        at += size
    tell()
    return bytes([len(data) & 127 | 128, len(data) >> 7]) + bytes(out)


def test_a_document_of_pages_counts_as_unreadable() -> None:
    """The guide says that office files are read. In one of Apple the name stood torn into pieces,
    and it left without a word."""
    text = f"Οι κ. Χατζηδάκης, Χατζηγιάννης, Θεοδώρα και Θεοδώρου. Υπογράφει: {NAME}. Τέλος."
    body = snappy(text.encode())
    held = BytesIO()
    with zipfile.ZipFile(held, "w") as archive:
        archive.writestr("Index/Document.iwa", b"\0" + struct.pack("<I", len(body))[:3] + body)
    [hit] = of(held.getvalue())
    assert (hit.rule, hit.kind) == (
        "unreadable",
        "it is a document of Pages, Numbers or Keynote",
    )


@pytest.mark.parametrize(
    "begins", [b"PAR1\x15\4", b"Obj\1\4", b"\x89HDF\r\n\x1a\n", b"mozLz40\0", b"ARROW1\0\0"]
)
def test_a_table_that_packs_its_pieces_counts_as_unreadable(begins: bytes) -> None:
    assert rules(begins + bytes(200) + LATIN[:9].encode() + bytes(200)) == {"unreadable"}


def test_a_photo_that_was_turned_into_a_png_keeps_no_place_and_no_name() -> None:
    """ImageMagick writes the data of the camera as hexadecimal into a text of the picture."""

    def profile(kind: str, data: bytes, packs: bool = True) -> bytes:
        said = f"\n{kind}\n{len(data):8d}\n" + "\n".join(lines_of(data.hex(), 72)) + "\n"
        name = f"Raw profile type {kind}".encode()
        if packs:
            return png(chunk(b"zTXt", name + b"\0\0" + zlib.compress(said.encode())))
        return png(chunk(b"tEXt", name + b"\0" + said.encode()))

    signed = b"8BIM\4\4\0\0\0\0\0\x20\x1c\2\x50\0\x0f" + LATIN.encode()
    for packs in (True, False):
        assert rules(profile("exif", b"Exif\0\0" + exif(0x8825), packs)) == {"place-of-a-picture"}
        assert rules(profile("iptc", signed, packs)) == {"owner-data"}
        assert of(profile("exif", b"Exif\0\0" + exif(0x0110), packs)) == []


def test_a_line_in_an_old_encoding_between_others_is_read() -> None:
    """Somebody has added a line to a file with another program. The whole file was read in the old
    encoding, the other lines were nonsense in it, and so nobody read the one."""
    others = "Μια γραμμή του αρχείου, όπως πρέπει\n" * 30
    for old in ("cp1253", "iso8859-7", "cp737"):
        hits = of(others.encode() + f"{NAME}\n".encode(old) + others.encode())
        assert {(one.line, one.kind) for one in hits} == {(31, "your full name")}
    assert of(others.encode() + "άλλη γραμμή\n".encode("cp1253")) == []


# ---------- a name ----------


@pytest.mark.parametrize(
    ("name", "text"),
    [
        # `μπ` in the middle of a word is `mb` in most passports.
        ("Χαράλαμπος Λάμπρου", "by Lambrou"),
        ("Charalambos Lambrou", "ο κ. Λάμπρου"),
        ("Κώστας Καμπάνης", "K. Kambanis"),
        ("Αντρέας Χαραλάμπους", "Charalambous"),
        # An `e` for `η` or `οι`, as on Cyprus.
        ("Ανδρέας Δημητρίου", "by Demetriou"),
        ("Andreas Demetriou", "του Δημητρίου"),
        ("Νίκος Δημητριάδης", "Demetriades"),
        ("Ζωή Σωτηρίου", "by Soteriou"),
        ("Zoe Soteriou", "της Σωτηρίου"),
        ("Άρης Γρηγορίου", "by Gregoriou"),
        ("Λίνα Κληρίδη", "Lina Clerides"),
        ("Μάνος Ηλιάδης", "M. Eliades"),
        ("Πάνος Ηλιόπουλος", "Eliopoulos"),
        ("Ρίτα Ηρακλέους", "Heracleous"),
        ("Ανδρέας Οικονόμου", "by Economou"),
        ("Andreas Economou", "του Οικονόμου"),
        ("Λία Οικονομίδη", "Economides"),
        # The own name in Latin letters, as git mostly has it.
        ("Eleni Hadjigeorgiou", "η Χατζηγεωργίου"),
        ("Giorgos Papageorghiou", "ο Παπαγεωργίου"),
        ("Petros Papayeoryiou", "ο Παπαγεωργίου"),
        ("Rena Vayenas", "ο Βαγενάς"),
        ("Nikos Kaloyannis", "του Καλογιάννη"),
        ("Νίκος Καλογιάννης", "Kaloyannis"),
        ("Nikos Mavroyannis", "ο Μαυρογιάννης"),
        ("Νίκος Λογιάδης", "Loyiadis"),
        ("Ilias Gikas", "ο Γκίκας"),
        ("Ilias Gioulekas", "ο Γκιουλέκας"),
        ("Ηλίας Γκιζίκης", "by Ghizikis"),
        ("Ilias Ghizikis", "του Γκιζίκη"),
        ("Ilias Gikas", "του Γκίκα"),
        ("Nikos Zambas", "του Ζάμπα"),
        ("Nikos Hadjis", "του Χατζή"),
        ("Nikos Kondos", "του Κοντού"),
        # The whole family, and a nine for `θ`.
        ("Θανάσης Τσακίρης", "οι Τσακίρηδες"),
        ("Θανάσης Τσακίρης", "twn Tsakirhdwn"),
        ("Κώστας Θωμόπουλος", "o 9wmopoulos"),
        ("Άννα Ευσταθίου", "eusta9iou"),
    ],
)
def test_a_name_is_found_in_the_spellings_of_passports(name: str, text: str) -> None:
    assert [one.kind for one in looked(text, {name: FULL_NAME})] == ["your full name"]


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("Ανδρέας Οικονόμου", "the economy, economic growth, an economist, economical"),
        ("Χαράλαμπος Λάμπρου", "a lamb, a lab, Lambda and a number"),
        ("Ανδρέας Δημητρίου", "a demo, a metre, geometry and trie"),
        ("Άρης Γρηγορίου", "the Gregorian calendar"),
        ("Ζωή Σωτηρίου", "sort, esoteric"),
        ("Ilias Gikas", "gigas, geeks, i give"),
        ("Νίκος Λογιάδης", "loyal, employees, your story, a logic"),
        ("Θανάσης Τσακίρης", "a kiosk"),
    ],
)
def test_a_word_that_only_sounds_a_little_like_it_is_left_alone(name: str, text: str) -> None:
    assert looked(text, {name: FULL_NAME}) == []


@pytest.mark.parametrize(
    "text",
    [
        r"author = {Wei{\ss}m{\"u}ller, J{\"u}rgen}",
        r"\author{J\"urgen Wei\ss m\"uller}",
        r"\author{J\"{u}rgen Wei{\ss}m\"{u}ller}",
        r"Wei\-\ss m\"ul\-ler",
        "\\x{57}\\x{65}\\x{69}\\x{df}\\x{6d}\\x{fc}\\x{6c}\\x{6c}\\x{65}\\x{72}",
        "Weiß\x1b[1;31mmüll\x1b[0mer",
    ],
    ids=["a list of books", "LaTeX", "LaTeX with braces", "places to cut", "Perl", "a terminal"],
)
def test_a_name_with_signs_of_a_program_in_it_is_read(text: str) -> None:
    assert [one.kind for one in looked(text, {"Jürgen Weißmüller": FULL_NAME})] == [
        "your full name"
    ]


@pytest.mark.parametrize(
    "text", ["210/" + "6123456", "τηλ. 2310/" + "123456", "tel: 210/" + "61.23.456"]
)
def test_a_phone_with_a_slash_is_found(text: str) -> None:
    assert [one.rule for one in of(text)] == ["phone"]
    assert of(f"packages/{text[-6:]}/210/2026") == []


@pytest.mark.parametrize("date", ["22/10/2025", "2" + "8.12.2026", "25-2-2026"])
def test_a_day_and_an_hour_behind_a_call_are_no_phone(date: str) -> None:
    assert of(f"phone call {date} 14:30, τηλεφώνημα {date} 10:00") == []


def test_no_finding_of_these_says_the_word() -> None:
    for data in (certificate(0), NAME.encode()):
        said = json.dumps([[one.path, one.kind] for one in of(binascii.hexlify(data))])
        assert said != "[]"
        assert "chatz" not in said.casefold() and "χατζ" not in said.casefold()
