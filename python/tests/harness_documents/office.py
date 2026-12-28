"""Documents that are put together here, part by part, in the forms in which the programs of others
write them."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import zipfile
import zlib
from collections.abc import Mapping
from typing import Any, Final

from harness_documents.reader import text_of

_OFFICE: Final = "http://schemas.openxmlformats.org"
WORD: Final = f"{_OFFICE}/wordprocessingml/2006/main"
SHEET: Final = f"{_OFFICE}/spreadsheetml/2006/main"
SLIDE: Final = f"{_OFFICE}/presentationml/2006/main"
DRAWING: Final = f"{_OFFICE}/drawingml/2006/main"
LINKS: Final = f"{_OFFICE}/officeDocument/2006/relationships"
_OPEN: Final = "urn:oasis:names:tc:opendocument:xmlns"


def zipped(parts: Mapping[str, str | bytes], pack: int = zipfile.ZIP_DEFLATED) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", pack) as made:
        for name, text in parts.items():
            made.writestr(name, text)
    return out.getvalue()


def docx(body: str, **others: str | bytes) -> bytes:
    """`others` are parts below `word/`: `styles` is `word/styles.xml`."""
    root = f'<w:document xmlns:w="{WORD}"><w:body>{body}</w:body></w:document>'
    return zipped(
        {"word/document.xml": root, **{f"word/{name}.xml": text for name, text in others.items()}}
    )


def word(tag: str, inner: str) -> str:
    return f'<w:{tag} xmlns:w="{WORD}">{inner}</w:{tag}>'


def paragraph(*runs: str, about: str = "") -> str:
    return f"<w:p>{f'<w:pPr>{about}</w:pPr>' if about else ''}{''.join(runs)}</w:p>"


def run(text: str, about: str = "") -> str:
    given = f"<w:rPr>{about}</w:rPr>" if about else ""
    return f'<w:r>{given}<w:t xml:space="preserve">{text}</w:t></w:r>'


def links(targets: Mapping[str, tuple[str, str]]) -> str:
    """What a part points to: the kind and the place of each, by its ID."""
    inner = "".join(
        f'<Relationship Id="{name}" Type="{LINKS}/{kind}" Target="{target}"/>'
        for name, (kind, target) in targets.items()
    )
    return f'<Relationships xmlns="{_OFFICE}/package/2006/relationships">{inner}</Relationships>'


def more(data: bytes, parts: Mapping[str, str | bytes]) -> bytes:
    """The same document with these parts, beside its own or in their place."""
    with zipfile.ZipFile(io.BytesIO(data)) as old:
        return zipped({name: old.read(name) for name in old.namelist()} | dict(parts))


def xlsx(
    sheets: Mapping[str, str],
    *,
    texts: str = "",
    styles: str = "",
    about: str = "",
    states: Mapping[str, str] | None = None,
) -> bytes:
    """The rows of each sheet by its name."""
    states, count = states or {}, len(sheets)
    listed = "".join(
        f'<sheet name="{name}" sheetId="{at}" r:id="r{at}"'
        f"{f' state="{states[name]}"' if name in states else ''}/>"
        for at, name in enumerate(sheets, start=1)
    )
    parts: dict[str, str | bytes] = {
        "xl/workbook.xml": f'<workbook xmlns="{SHEET}" xmlns:r="{LINKS}">{about}'
        f"<sheets>{listed}</sheets></workbook>",
        "xl/_rels/workbook.xml.rels": links(
            {f"r{at}": ("worksheet", f"worksheets/sheet{at}.xml") for at in range(1, count + 1)}
        ),
    }
    for at, rows in enumerate(sheets.values(), start=1):
        sheet = f'<worksheet xmlns="{SHEET}"><sheetData>{rows}</sheetData></worksheet>'
        parts[f"xl/worksheets/sheet{at}.xml"] = sheet
    if texts:
        parts["xl/sharedStrings.xml"] = f'<sst xmlns="{SHEET}">{texts}</sst>'
    if styles:
        parts["xl/styles.xml"] = f'<styleSheet xmlns="{SHEET}">{styles}</styleSheet>'
    return zipped(parts)


def pptx(slides: list[str], notes: Mapping[int, str], *, order: list[int] | None = None) -> bytes:
    """`notes`: what is said to a slide, by its number."""
    count = len(slides)
    shown = "".join(
        f'<p:sldId id="{255 + at}" r:id="s{at}"/>' for at in order or range(1, count + 1)
    )
    spaces = f'xmlns:p="{SLIDE}" xmlns:a="{DRAWING}" xmlns:r="{LINKS}"'
    parts: dict[str, str | bytes] = {
        "ppt/presentation.xml": f"<p:presentation {spaces}><p:sldIdLst>{shown}</p:sldIdLst>"
        "</p:presentation>",
        "ppt/_rels/presentation.xml.rels": links(
            {f"s{at}": ("slide", f"slides/slide{at}.xml") for at in range(1, count + 1)}
        ),
    }
    for at, slide in enumerate(slides, start=1):
        parts[f"ppt/slides/slide{at}.xml"] = slide.replace("<p:sld", f"<p:sld {spaces}", 1)
    for at, text in notes.items():
        parts[f"ppt/slides/_rels/slide{at}.xml.rels"] = links(
            {"n": ("notesSlide", f"../notesSlides/notesSlide{at}.xml")}
        )
        number = '<a:fld type="slidenum"><a:t>7</a:t></a:fld>'
        parts[f"ppt/notesSlides/notesSlide{at}.xml"] = (
            f"<p:notes {spaces}>{shape(text)}<p:sp><p:txBody><a:p>{number}</a:p></p:txBody></p:sp>"
            "</p:notes>"
        )
    return zipped(parts)


def shape(*paragraphs: str) -> str:
    inner = "".join(f"<a:p><a:r><a:t>{text}</a:t></a:r></a:p>" for text in paragraphs)
    return f"<p:sp><p:txBody>{inner}</p:txBody></p:sp>"


def open_document(kind: str, body: str, styles: str = "") -> bytes:
    """`kind`: text, spreadsheet or presentation."""
    names = {name: name for name in ("office", "text", "table", "presentation", "style")}
    names |= {"draw": "drawing", "fo": "xsl-fo-compatible"}
    spaces = " ".join(f'xmlns:{short}="{_OPEN}:{name}:1.0"' for short, name in names.items())
    content = (
        f"<office:document-content {spaces}><office:automatic-styles>{styles}"
        f"</office:automatic-styles><office:body><office:{kind}>{body}</office:{kind}>"
        "</office:body></office:document-content>"
    )
    return zipped(
        {"mimetype": f"application/vnd.oasis.opendocument.{kind}", "content.xml": content}
    )


def notebook(*cells: Mapping[str, Any]) -> bytes:
    return json.dumps({"cells": list(cells), "nbformat": 4}, ensure_ascii=False).encode()


def lines(data: bytes) -> list[str]:
    return text_of(data)[0].splitlines()


def asked(data: bytes, seconds: float = 60) -> dict[str, Any]:
    """The whole program, as the tools start it."""
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-m", "harness_documents"],
        input=data, capture_output=True, timeout=seconds, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr.decode()
    answer: dict[str, Any] = json.loads(done.stdout)
    return answer


def pdf(
    *pages: str, root: str = "", trailer: str = "", notes: str = "", more: tuple[bytes, ...] = ()
) -> bytes:
    """A page for each text, with a font of its own that says which letter each sign is. An empty
    text is a page without any. `more` are objects of the caller: the first one has number 5."""
    font = 5 + len(more)
    first = font + 4
    kids = " ".join(f"{first + 2 * nth} 0 R" for nth in range(len(pages)))
    letters = sorted({letter for page in pages for letter in page if letter != "\n"})
    code = {letter: nth + 1 for nth, letter in enumerate(letters)}
    known = "\n".join(f"<{nth:04x}> <{ord(letter):04x}>" for letter, nth in code.items())
    cmap = (
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Own def\n"
        "1 begincodespacerange <0000> <ffff> endcodespacerange\n"
        f"{len(code)} beginbfchar\n{known}\nendbfchar\nendcmap end end"
    )
    objects: list[bytes] = [
        f"<< /Type /Catalog /Pages 2 0 R {root} >>".encode(),
        f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode(),
        b"null",
        b"null",
        *more,
        f"<< /Type /Font /Subtype /Type0 /BaseFont /Own /Encoding /Identity-H "
        f"/DescendantFonts [{font + 1} 0 R] /ToUnicode {font + 3} 0 R >>".encode(),
        f"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Own /CIDSystemInfo << /Registry (Adobe) "
        f"/Ordering (Identity) /Supplement 0 >> /FontDescriptor {font + 2} 0 R /DW 600 >>".encode(),
        b"<< /Type /FontDescriptor /FontName /Own /Flags 4 /FontBBox [0 0 600 800] /ItalicAngle 0 "
        b"/Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
        _stream(cmap.encode()),
    ]
    for nth, page in enumerate(pages):
        shown = " T* ".join(
            "<" + "".join(f"{code[letter]:04x}" for letter in line) + "> Tj"
            for line in page.split("\n")
        )
        words = f"BT /F1 12 Tf 14 TL 72 720 Td {shown} ET" if page else ""
        objects += [
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] {notes} /Contents "
            f"{first + 2 * nth + 1} 0 R /Resources << /Font << /F1 {font} 0 R >> >> >>".encode(),
            _stream(words.encode()),
        ]
    return numbered(objects, trailer)


def _stream(data: bytes, about: str = "") -> bytes:
    return b"<< /Length %d %s >>\nstream\n%s\nendstream" % (len(data), about.encode(), data)


def packed(data: bytes) -> bytes:
    return _stream(zlib.compress(data, 9), "/Filter /FlateDecode")


def numbered(objects: list[bytes], trailer: str) -> bytes:
    out, places = bytearray(b"%PDF-1.7\n"), []
    for number, body in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    at = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % place for place in places)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R {trailer} >>\n".encode()
    return bytes(out + b"startxref\n%d\n%%%%EOF\n" % at)
