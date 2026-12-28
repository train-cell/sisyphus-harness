"""Documents that are put together here, part by part, in the forms in which the programs of others
write them."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import zipfile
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


def links(targets: Mapping[str, str]) -> str:
    inner = "".join(
        f'<Relationship Id="{name}" Target="{target}"/>' for name, target in targets.items()
    )
    return f'<Relationships xmlns="{_OFFICE}/package/2006/relationships">{inner}</Relationships>'


def xlsx(
    sheets: Mapping[str, str],
    *,
    texts: str = "",
    styles: str = "",
    about: str = "",
    states: Mapping[str, str] | None = None,
) -> bytes:
    """The rows of each sheet by its name."""
    states = states or {}
    listed = "".join(
        f'<sheet name="{name}" sheetId="{at}" r:id="r{at}"'
        f"{f' state="{states[name]}"' if name in states else ''}/>"
        for at, name in enumerate(sheets, start=1)
    )
    parts: dict[str, str | bytes] = {
        "xl/workbook.xml": f'<workbook xmlns="{SHEET}" xmlns:r="{LINKS}">{about}'
        f"<sheets>{listed}</sheets></workbook>",
        "xl/_rels/workbook.xml.rels": links(
            {f"r{at}": f"worksheets/sheet{at}.xml" for at in range(1, len(sheets) + 1)}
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
            {f"s{at}": f"slides/slide{at}.xml" for at in range(1, count + 1)}
        ),
    }
    for at, slide in enumerate(slides, start=1):
        parts[f"ppt/slides/slide{at}.xml"] = slide.replace("<p:sld", f"<p:sld {spaces}", 1)
    for at, text in notes.items():
        parts[f"ppt/slides/_rels/slide{at}.xml.rels"] = links(
            {"n": f"../notesSlides/notesSlide{at}.xml"}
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
