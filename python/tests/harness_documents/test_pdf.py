"""A PDF is read page by page, and whatever its text leaves out is said."""

from __future__ import annotations

import io
import time

import pytest
from harness_documents import __main__ as program
from harness_documents.errors import DocumentFailure
from harness_documents.reader import text_of
from pypdf import PdfReader, PdfWriter
from tests.harness_documents.office import asked, packed, pdf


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
    ticks = iter(range(0, 1000, 15))
    monkeypatch.setattr("harness_documents.pdf.time.monotonic", lambda: float(next(ticks)))
    text, notes = text_of(pdf("α", "β", "γ", "δ"))
    assert text == "## page 1\nα\n\n## page 2\nβ\n"
    assert notes == ["only its first 2 pages of 4 were read: the rest takes long"]


def test_too_much_memory_ends_the_program_with_a_word(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ended: list[int] = []
    monkeypatch.setattr(program, "MOST_MEMORY", 1)
    monkeypatch.setattr("harness_documents.__main__.os._exit", ended.append)
    program._watch()
    assert ended == [0]
    assert "it needs too much memory" in capsys.readouterr().out
