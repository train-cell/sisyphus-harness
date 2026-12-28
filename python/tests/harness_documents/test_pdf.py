"""A PDF is read page by page, and whatever its text leaves out is said."""

from __future__ import annotations

import hashlib
import io
import json
import re
import subprocess
import sys
import time

import pytest
from harness_documents.errors import DocumentFailure
from harness_documents.reader import text_of
from pypdf import PdfReader, PdfWriter
from pypdf._crypt_providers import rc4_encrypt
from pypdf._encryption import AlgV4
from tests.harness_documents.office import asked, numbered, packed, pdf

# What the standard puts behind a short password.
PAD = bytes.fromhex("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a")


def refused(data: bytes) -> DocumentFailure:
    with pytest.raises(DocumentFailure) as found:
        text_of(data)
    return found.value


def closed(data: bytes, user: str) -> bytes:
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(data)))
    writer.encrypt(user_password=user, owner_password="of the owner", algorithm="RC4-128")
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_each_page_has_its_number_and_its_lines_in_every_language() -> None:
    answer = asked(pdf("Τιμολόγιο 12\nΣύνολο: 40 €", "Second page"))
    assert answer == {
        "ok": True,
        "text": "## page 1\nΤιμολόγιο 12\nΣύνολο: 40 €\n\n## page 2\nSecond page\n",
        "notes": [],
    }


def test_words_before_the_beginning_do_not_matter() -> None:
    assert "Second" in text_of(b"From: a mail\r\n\r\n" + pdf("Second page"))[0]


def test_a_page_that_is_a_picture_is_named_and_not_taken_for_an_empty_one() -> None:
    text, notes = text_of(pdf("α", "", ""))
    assert text == "## page 1\nα\n\n## page 2\n\n## page 3\n"
    why = "pages have no text that can be read: they are pictures, for example from a scanner"
    assert notes == [f"2 of its 3 {why}, or damaged"]
    _, all_of_them = text_of(pdf("", ""))
    assert all_of_them == [f"2 of its 2 {why}, or damaged", "no text was found in it"]


def test_what_people_wrote_onto_a_page_and_into_a_form_is_read() -> None:
    more = (
        b"<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents (Ask Maria) >>",
        b"<< /Type /Annot /Subtype /Widget /FT /Tx /Rect [0 0 9 9] /T (Name) /V (Nikos) >>",
        b"<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] >>",
    )
    text, notes = text_of(pdf("α", notes="/Annots [5 0 R 6 0 R 7 0 R]", more=more))
    assert text == "## page 1\nα\nnotes: Ask Maria\nnotes: Name: Nikos\n"
    assert notes == []


def test_letters_without_names_are_not_passed_on_as_if_they_were_right() -> None:
    odd = "\u0378\u0896\ue010"
    marks = f"{odd * 6} three marks of a list"
    assert text_of(pdf(marks))[1] == []
    assert text_of(pdf(odd * 7))[1] == [
        "its letters have no names in the file, so what stands here can be wrong: compare it "
        "with the page"
    ]


def test_other_files_and_programs_inside_are_named_and_not_opened() -> None:
    root = "/Names << /EmbeddedFiles << /Names [] >> /JavaScript << /Names [] >> >>"
    _, notes = text_of(pdf("α", root=root))
    assert notes == [
        "it has other files inside, which are not read",
        "it has a program inside: it was not run, and its text is not here",
    ]


def test_only_a_password_that_somebody_has_to_know_closes_it() -> None:
    assert text_of(closed(pdf("ανοιχτό"), ""))[0] == "## page 1\nανοιχτό\n"
    failure = refused(closed(pdf("κλειστό"), "secret"))
    assert (failure.code, failure.why) == (
        "ERR_DOCUMENT_BROKEN",
        "it is closed with a password",
    )


@pytest.mark.parametrize(
    "data",
    [
        b"%PDF-1.7\n",
        b"%PDF-1.7\n" + b"\xff" * 5000,
        pdf("α").replace(b"/Pages 2 0 R", b"/Pages 9 9 R"),
    ],
)
def test_a_damaged_one_is_refused_in_words(data: bytes) -> None:
    assert refused(data).why == "it is no PDF, or it is damaged"


def test_no_place_of_a_damaged_file_ends_the_program_without_an_answer() -> None:
    """Every hundredth byte of a good file is changed, one at a time."""
    good = pdf("Μία σελίδα", "Two", notes="/Annots [5 0 R]", more=(b"<< /Contents (x) >>",))
    for at in range(0, len(good), 97):
        for sign in b"\x00<9":
            bad = good[:at] + bytes([sign]) + good[at + 1 :]
            try:
                text_of(bad)
            except DocumentFailure as failure:
                assert failure.code.startswith("ERR_DOCUMENT_")


def test_one_damaged_page_leaves_the_others() -> None:
    said = "[a part of this page is damaged and cannot be read]"
    odd = b"<< /Length 1 /Filter /OfNobody >>\nstream\nx\nendstream"
    data = pdf("α", "β", more=(odd,)).replace(b"/Contents 11 0 R", b"/Contents 5 0 R ")
    assert text_of(data) == (f"## page 1\n{said}\n\n## page 2\nβ\n", [])
    # What stands on the page stays when only the notes on it are damaged.
    assert text_of(pdf("α", notes="/Annots [99 0 R]")) == (f"## page 1\nα\n{said}\n", [])


def test_a_small_file_that_unpacks_to_gigabytes_ends_with_an_answer() -> None:
    bomb = packed(b"q Q\n" * (60 << 20))
    data = pdf("α", "β", more=(bomb,)).replace(b"/Contents 11 0 R", b"/Contents 5 0 R ")
    assert len(data) < 1 << 20
    began = time.monotonic()
    answer = asked(data)
    assert time.monotonic() - began < 60
    assert answer["ok"] is False or "β" in answer["text"]


def test_a_file_that_takes_long_gives_the_pages_that_it_has(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("harness_documents.pdf.LONGEST_S", 0.02)
    text, notes = text_of(pdf(*["α" * 20_000] * 60))
    shown = text.count("## page ")
    assert 1 <= shown < 60
    assert notes == [f"only its first {shown} pages of 60 were read: the rest takes long"]


def test_too_much_memory_ends_the_program_with_a_word() -> None:
    """The real program with a page that unpacks to a text of 30 MB, and a smaller limit."""
    page = b"BT /F1 12 Tf (" + b"a" * (30 << 20) + b") Tj ET"
    data = re.sub(
        rb"/Contents (?!5 )[0-9]+ 0 R", b"/Contents 5 0 R", pdf("α", more=(packed(page),))
    )
    smaller = (
        "from harness_documents import __main__ as it\n"
        "it.MOST_MEMORY = 300 << 20\n"
        "it.main(['--inside'])"
    )
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", smaller],
        input=data,
        capture_output=True,
        timeout=60,
        check=False,
    )
    why = "it needs too much memory"
    assert json.loads(done.stdout) == {"ok": False, "code": "ERR_DOCUMENT_TOO_LARGE", "why": why}


def locked(password: bytes) -> bytes:
    """A PDF whose text is closed with AES, as most programs do it today. The check of the password
    is a right one. The text stays as it was, because nobody here can close it."""
    ident, owner, allowed = b"0123456789abcdef", bytes(range(32)), 0xFFFFFFFC
    key = AlgV4.compute_key(password, 4, 128, owner, allowed, ident, True)
    check = hashlib.md5(PAD + ident).digest()
    for turn in range(20):
        check = rc4_encrypt(bytes(byte ^ turn for byte in key), check)
    about = (
        f"<< /Filter /Standard /V 4 /R 4 /Length 128 /P -4 /O <{owner.hex()}> "
        f"/U <{(check + bytes(16)).hex()}> /StmF /StdCF /StrF /StdCF "
        "/CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> >>"
    )
    trailer = f"/Encrypt 5 0 R /ID [<{ident.hex()}> <{ident.hex()}>]"
    return pdf("α", more=(about.encode(),), trailer=trailer)


def test_one_that_is_locked_with_aes_is_refused_in_true_words() -> None:
    """Everybody can open the first one without a password, so nobody may be told of one."""
    why = refused(locked(b"")).why
    assert why.startswith("it is locked with AES, which is not opened here")
    assert refused(locked(b"secret")).why == "it is closed with a password"


def test_a_page_that_is_packed_in_an_unknown_way_does_not_end_the_program() -> None:
    odd = b"<< /Length 1 /Filter /BrotliDecode >>\nstream\nx\nendstream"
    data = pdf("α", "β", more=(odd,)).replace(b"/Contents 11 0 R", b"/Contents 5 0 R ")
    said = "[a part of this page is damaged and cannot be read]"
    assert text_of(data)[0] == f"## page 1\n{said}\n\n## page 2\nβ\n"


def test_a_program_that_begins_with_the_file_is_named() -> None:
    begins = "/OpenAction << /S /JavaScript /JS (app.alert(1)) >>"
    said = "it has a program inside: it was not run, and its text is not here"
    assert text_of(pdf("α", root=begins))[1] == [said]
    assert text_of(pdf("α", root="/OpenAction [3 0 R /Fit]"))[1] == []


@pytest.mark.parametrize(
    "objects",
    [
        ["<< /Type /Pages /Kids [2 0 R 2 0 R] /Count 2 >>"],
        ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Pages /Kids [2 0 R] /Count 1 >>"],
        [f"<< /Type /Pages /Kids [{at} 0 R {at} 0 R] /Count 2 >>" for at in range(3, 40)],
        ["<< /Type /Pages /Kids [3 0 R] /Count 1000000000 >>", "<< /Type /Page /Parent 2 0 R >>"],
    ],
)
def test_a_tree_of_pages_without_an_end_ends(objects: list[str]) -> None:
    began = time.monotonic()
    root = "<< /Type /Catalog /Pages 2 0 R >>"
    try:
        text = text_of(numbered([one.encode() for one in [root, *objects]], ""))[0]
    except DocumentFailure as failure:
        text = failure.why
    assert len(text) < 1000
    assert time.monotonic() - began < 20
