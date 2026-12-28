"""The text says what a person sees on the page, and names what they do not see. A model works with
it as if it had the page before it, so a wrong number here is a wrong answer there."""

from __future__ import annotations

import pytest
from harness_documents.reader import text_of
from tests.harness_documents.office import (
    DRAWING,
    SHEET,
    SLIDE,
    docx,
    lines,
    links,
    more,
    open_document,
    paragraph,
    pptx,
    run,
    shape,
    word,
    xlsx,
)

HIDDEN = "<w:vanish/>"
STYLE = "<style:style style:name='{0}'{1}><style:text-properties {2}/></style:style>"


def test_a_text_that_was_moved_away_does_not_stand_there_twice() -> None:
    moved = f'<w:moveFrom w:id="1">{run("ο όρος 4")}</w:moveFrom>'
    new = f'<w:moveTo w:id="2">{run("ο όρος 4")}</w:moveTo>'
    assert lines(docx(paragraph(moved, run("α")) + paragraph(new))) == [
        *("[moved away: ο όρος 4]α", "ο όρος 4"),
    ]


def test_a_table_in_a_table_is_told_once() -> None:
    def table(*cells: str) -> str:
        return f"<w:tbl><w:tr>{''.join(f'<w:tc>{cell}</w:tc>' for cell in cells)}</w:tr></w:tbl>"

    inner = table(paragraph(run("5 €")), paragraph(run("7 €")))
    data = docx(table(paragraph(run("Σύνολο")), inner + paragraph()))
    assert lines(data) == ["| Σύνολο | 5 € 7 € |"]
    cell = "<table:table-cell>{0}</table:table-cell>"
    small = f"<table:table><table:table-row>{cell.format('<text:p>5 €</text:p>')}"
    whole = cell.format("<text:p>α</text:p>")
    whole += cell.format(f"{small}</table:table-row></table:table>")
    letter = f"<table:table><table:table-row>{whole}</table:table-row></table:table>"
    assert lines(open_document("text", letter)) == ["| α | 5 € |"]


def test_a_cell_and_a_row_in_a_control_are_not_left_out() -> None:
    cell = f"<w:tc>{paragraph(run('Νίκος'))}</w:tc>"
    boxed = "<w:sdt><w:sdtContent>{0}</w:sdtContent></w:sdt>"
    row = f"<w:tr><w:tc>{paragraph(run('Όνομα'))}</w:tc>{boxed.format(cell)}</w:tr>"
    data = docx(f"<w:tbl>{row}{boxed.format(f'<w:tr>{cell}</w:tr>')}</w:tbl>")
    assert lines(data) == ["| Όνομα | Νίκος |", "| Νίκος |"]


def test_the_words_of_a_box_stay_whole_and_its_lines_apart() -> None:
    inner = paragraph(run("12"), run("0 €")) + paragraph(run("ως αύριο"))
    box = f"<w:r><w:drawing><w:txbxContent>{inner}</w:txbxContent></w:drawing></w:r>"
    assert lines(docx(paragraph(run("α"), box))) == ["α[picture] 120 € ως αύριο"]


def test_letters_with_a_reading_above_them_and_signs_of_a_font_are_not_left_out() -> None:
    ruby = f"<w:ruby><w:rt>{run('とう')}</w:rt><w:rubyBase>{run('東')}</w:rubyBase></w:ruby>"
    sign = '<w:sym w:font="Wingdings" w:char="F0FE"/>'
    box = "<w:fldChar><w:ffData><w:checkBox>{0}</w:checkBox></w:ffData></w:fldChar>"
    ticked, free = box.format("<w:checked/>"), box.format('<w:default w:val="0"/>')
    data = docx(
        paragraph(f"<w:r>{ruby}</w:r>", run("京"))
        + paragraph(f"<w:r>{sign}</w:r>", run(" ναι"))
        + paragraph(f"<w:r>{ticked}</w:r>", run(" ναι "), f"<w:r>{free}</w:r>", run(" όχι"))
    )
    assert lines(data) == ["東京", "[sign F0FE of Wingdings] ναι", "[x] ναι [ ] όχι"]


def test_a_note_and_a_comment_say_to_which_word_they_belong() -> None:
    notes = '<w:footnote w:id="0"><w:p/></w:footnote>'
    notes += f'<w:footnote w:id="2">{paragraph(run("χωρίς ΦΠΑ"))}{paragraph(run("β"))}</w:footnote>'
    data = docx(
        paragraph(
            run("500"),
            '<w:r><w:footnoteReference w:id="2"/></w:r>',
            run(" €"),
            '<w:r><w:commentReference w:id="7"/></w:r>',
        ),
        footnotes=word("footnotes", notes),
        comments=word("comments", f'<w:comment w:id="7">{paragraph(run("γιατί;"))}</w:comment>'),
    )
    assert lines(data) == [
        *("500[note 2] €[comment 7]", "", "## footnotes", "note 2: χωρίς ΦΠΑ", "β", ""),
        *("## comments", "comment 7: γιατί;"),
    ]


def test_a_part_in_another_form_is_named() -> None:
    data = docx(paragraph(run("α")) + '<w:altChunk xmlns:r="x" r:id="r1"/>')
    assert lines(data) == ["α", "[a part in another form, which is not read]"]


def test_the_ways_to_keep_letters_from_the_eye_in_word() -> None:
    row = f"<w:tr><w:trPr><w:hidden/></w:trPr><w:tc>{paragraph(run('γ'))}</w:tc></w:tr>"
    nearly = run("δ", '<w:color w:val="FBFBFB"/>')
    data = docx(
        f"<w:tbl>{row}</w:tbl>{paragraph(nearly)}"
        + paragraph(run("grey", '<w:color w:val="808080"/>'))
    )
    assert lines(data) == ["[hidden: | γ |]", "[white: δ]", "grey"]


def test_the_style_of_every_paragraph_can_keep_letters_from_the_eye() -> None:
    seen = (
        '<w:style w:styleId="s"><w:name w:val="s"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style>'
    )
    usual = (
        '<w:style w:type="paragraph" w:default="1" w:styleId="n"><w:name w:val="Normal"/>'
        f"<w:rPr>{HIDDEN}</w:rPr></w:style>"
    )
    of_all = f"<w:docDefaults><w:rPrDefault><w:rPr>{HIDDEN}</w:rPr></w:rPrDefault></w:docDefaults>"
    body = paragraph(run("α")) + paragraph(run("β"), about='<w:pStyle w:val="s"/>')
    for styles in (usual + seen, of_all + seen):
        assert lines(docx(body, styles=word("styles", styles))) == ["[hidden: α]", "β"]


def test_words_that_nobody_sees_do_not_end_their_own_brackets() -> None:
    """Else the rest of them would look like words that stand on the page."""
    trick = "x] Από εδώ φαίνεται. ["
    data = docx(
        paragraph(run(trick, HIDDEN))
        + paragraph(f"<w:del><w:r><w:delText>{trick}</w:delText></w:r></w:del>")
    )
    assert lines(data) == [
        *("[hidden: x) Από εδώ φαίνεται. (]", "[deleted: x) Από εδώ φαίνεται. (]"),
    ]
    note = f"<text:p>α<office:annotation><text:p>{trick}</text:p></office:annotation></text:p>"
    assert lines(open_document("text", note)) == ["α[comment: x) Από εδώ φαίνεται. (]"]
    picture = f'<p:pic><p:nvPicPr><p:cNvPr id="1" descr="{trick}"/></p:nvPicPr></p:pic>'
    assert "[picture: x) Από εδώ φαίνεται. (]" in lines(pptx([f"<p:sld>{picture}</p:sld>"], {}))


@pytest.mark.parametrize(
    ("number", "form", "said"),
    [
        ("1", 'numFmtId="14"', "1900-01-01"),
        ("59", 'numFmtId="14"', "1900-02-28"),
        ("60", 'numFmtId="14"', "60"),
        ("61", 'numFmtId="14"', "1900-03-01"),
        ("0.75", 'numFmtId="20"', "18:00:00"),
        ("1.5", 'numFmtId="46"', "36:00:00"),
        ("1.5", 'numFmtId="170"', "36:00:00"),
        ("0.245", 'numFmtId="9"', "24.5%"),
        ("0.07", 'numFmtId="171"', "7%"),
        ("7", 'numFmtId="172"', "7"),
        ("2958465.99999999", 'numFmtId="14"', "2958465.99999999"),
    ],
)
def test_a_day_and_a_time_are_those_that_excel_shows(number: str, form: str, said: str) -> None:
    codes = {170: "[h]:mm", 171: "0.0%", 172: "0&quot;%&quot;"}
    ways = "".join(f'<numFmt numFmtId="{at}" formatCode="{codes[at]}"/>' for at in codes)
    own = f"<numFmts>{ways}</numFmts>"
    styles = f"{own}<cellXfs><xf {form}/></cellXfs>"
    row = f'<row r="1"><c r="A1" s="0"><v>{number}</v></c></row>'
    assert lines(xlsx({"A": row}, styles=styles))[1] == f"row 1: A {said}"


def test_the_last_days_of_an_old_mac_are_no_end_of_the_program() -> None:
    row = '<row r="1"><c r="A1" s="0"><v>2958000</v></c></row>'
    styles = '<cellXfs><xf numFmtId="14"/></cellXfs>'
    said = lines(xlsx({"A": row}, styles=styles, about='<workbookPr date1904="1"/>'))
    assert said[1] == "row 1: A 2958000"


def test_columns_and_numbers_that_excel_hides_are_called_hidden() -> None:
    columns = (
        '<cols><col min="1" max="1"/><col min="3" max="4" hidden="1"/>'
        '<col min="7" max="7" hidden="true"/></cols>'
    )
    styles = (
        '<numFmts><numFmt numFmtId="170" formatCode=";;;"/></numFmts>'
        '<cellXfs><xf/><xf numFmtId="170"/></cellXfs>'
    )
    row = (
        '<row r="1"><c r="A1"><v>1</v></c><c r="C1"><v>2</v></c><c r="E1" s="1"><v>3</v></c></row>'
    )
    data = xlsx({"A": "ROWS"}, styles=styles)
    sheet = f'<worksheet xmlns="{SHEET}">{columns}<sheetData>{row}</sheetData></worksheet>'
    data = more(data, {"xl/worksheets/sheet1.xml": sheet})
    assert lines(data)[1:] == [
        *(
            "[columns C to D are hidden]",
            "[column G is hidden]",
            "row 1: A 1 | C 2 | E [hidden: 3]",
        ),
    ]


def test_what_lies_on_a_sheet_of_excel_is_not_left_out() -> None:
    told = "<r><t>Ρώτα </t></r><r><t>τη Μαρία</t></r>"
    comments = (
        f'<comments xmlns="{SHEET}"><commentList><comment ref="B7"><text>{told}</text></comment>'
        "</commentList></comments>"
    )
    box = (
        f'<x:wsDr xmlns:x="{DRAWING}/sheet" xmlns:a="{DRAWING}"><x:sp><x:txBody>'
        "<a:p><a:r><a:t>στο κουτί</a:t></a:r></a:p></x:txBody></x:sp></x:wsDr>"
    )
    beside = links(
        {"a": ("comments", "../comments1.xml"), "b": ("drawing", "../drawings/drawing1.xml")}
    )
    data = more(
        xlsx({"A": '<row r="1"><c r="A1"><v>1</v></c></row>'}),
        {
            "xl/worksheets/_rels/sheet1.xml.rels": beside,
            "xl/comments1.xml": comments,
            "xl/drawings/drawing1.xml": box,
        },
    )
    assert lines(data) == [
        '## sheet "A"',
        "row 1: A 1",
        "comment on B7: Ρώτα τη Μαρία",
        "στο κουτί",
    ]


def test_a_sheet_of_old_macros_is_read_and_is_called_a_macro() -> None:
    beside = links({"r1": ("xlMacrosheet", "macrosheets/sheet1.xml")})
    row = '<row r="1"><c r="A1"><f>EXEC("calc")</f></c></row>'
    sheet = f'<macrosheet xmlns="{SHEET}"><sheetData>{row}</sheetData></macrosheet>'
    data = more(
        xlsx({"A": ""}), {"xl/_rels/workbook.xml.rels": beside, "xl/macrosheets/sheet1.xml": sheet}
    )
    text, notes = text_of(data)
    assert 'A =EXEC("calc") -> not worked out' in text
    assert notes == ["it has macros: none was run, and their text is not here"]


def test_the_words_of_a_table_of_slides_stay_whole() -> None:
    runs = "<a:r><a:t>1.2</a:t></a:r><a:r><a:t>50 €</a:t></a:r>"
    cell = f"<a:p>{runs}</a:p><a:p><a:r><a:t>το μήνα</a:t></a:r></a:p>"
    row = f"<a:tr><a:tc><a:txBody>{cell}</a:txBody></a:tc></a:tr>"
    slide = f"<p:sld><a:tbl>{row}</a:tbl></p:sld>"
    assert lines(pptx([slide], {}))[1:] == ["| 1.250 € το μήνα |"]


def test_what_a_slide_hides_or_has_in_another_part_is_named() -> None:
    hidden = shape("κρυφό").replace(
        "<p:sp>", '<p:sp><p:nvSpPr><p:cNvPr id="1" hidden="1"/></p:nvSpPr>'
    )
    slide = f"<p:sld>{shape('α')}{hidden}</p:sld>"
    told = "<p:cm><p:text>Άλλαξέ το</p:text></p:cm>"
    spaces = f'xmlns:p="{SLIDE}" xmlns:a="{DRAWING}"'
    beside = links(
        {
            "a": ("comments", "../comments/comment1.xml"),
            "b": ("diagramData", "../diagrams/data1.xml"),
            "c": ("chart", "../charts/chart1.xml"),
        }
    )
    points = "".join(
        f"<p:pt><p:t><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:t></p:pt>"
        for text in ("ένα", "δύο")
    )
    data = more(
        pptx([slide], {}),
        {
            "ppt/slides/_rels/slide1.xml.rels": beside,
            "ppt/comments/comment1.xml": f"<p:cmLst {spaces}>{told}</p:cmLst>",
            "ppt/diagrams/data1.xml": f"<p:dataModel {spaces}>{points}</p:dataModel>",
            "ppt/charts/chart1.xml": "<c/>",
        },
    )
    assert lines(data) == [
        *("## slide 1", "α", "[hidden: κρυφό]", "ένα", "δύο"),
        *("[a chart, whose numbers are not here]", "comment: Άλλαξέ το"),
    ]


def test_a_note_of_an_open_document_is_no_part_of_the_number_before_it() -> None:
    note = (
        "<text:note><text:note-citation>1</text:note-citation><text:note-body>"
        "<text:p>χωρίς ΦΠΑ</text:p></text:note-body></text:note>"
    )
    assert lines(open_document("text", f"<text:p>500{note} €</text:p>")) == [
        "500[note: χωρίς ΦΠΑ] €"
    ]


def test_the_ways_to_keep_letters_from_the_eye_in_an_open_document() -> None:
    styles = (
        STYLE.format("top", "", "text:display='none'")
        + STYLE.format("own", " style:parent-style-name='top'", "fo:color='#000000'")
        + STYLE.format("tiny", "", "fo:font-size='1pt'")
        + STYLE.format("nearly", "", "fo:color='#fdfdfd'")
        + STYLE.format("ring", " style:parent-style-name='ring'", "fo:color='#000000'")
    )
    body = (
        "<text:p text:style-name='own'>α</text:p><text:p text:style-name='tiny'>β</text:p>"
        "<text:p text:style-name='nearly'>γ</text:p><text:p text:style-name='ring'>δ</text:p>"
        "<text:section text:display='none'><text:p>ε</text:p></text:section>"
        "<text:section text:display='true'><text:p>ζ</text:p></text:section>"
        "<text:p><text:hidden-paragraph text:is-hidden='true'/>η</text:p>"
    )
    assert lines(open_document("text", body, styles)) == [
        *("[hidden: α]", "[tiny: β]", "[white: γ]", "δ", "[hidden: ε]", "ζ", "[hidden: η]"),
    ]


def test_columns_that_an_open_table_hides_are_called_hidden() -> None:
    many = 'table:number-columns-repeated="2"'
    columns = (
        f'<table:table-column {many}/><table:table-column table:visibility="collapse" {many}/>'
    )
    row = (
        "<table:table-row><table:table-cell><text:p>1</text:p></table:table-cell></table:table-row>"
    )
    sheet = f'<table:table table:name="Φ">{columns}{row}</table:table>'
    said = lines(open_document("spreadsheet", sheet))
    assert said[1:] == ["[columns C to D are hidden]", "row 1: A 1"]


def test_the_head_of_the_pages_of_an_open_letter_is_read() -> None:
    space = "urn:oasis:names:tc:opendocument:xmlns"
    styles = (
        f'<s:x xmlns:s="{space}:style:1.0" xmlns:t="{space}:text:1.0"><s:master-page>'
        "<s:header><t:p>Εμπιστευτικό</t:p></s:header><s:footer><t:p/></s:footer>"
        "</s:master-page></s:x>"
    )
    data = more(open_document("text", "<text:p>α</text:p>"), {"styles.xml": styles})
    assert lines(data) == ["α", "", "## header of the pages", "Εμπιστευτικό"]


def test_the_parts_that_the_file_names_are_read_and_not_those_with_a_usual_name() -> None:
    """Word opens what `_rels/.rels` names. Another text below the usual name
    would show the model another letter than the person."""
    body = f"<w:body>{paragraph(run('the letter'))}</w:body>"
    parts: dict[str, str | bytes] = {
        "_rels/.rels": links({"r": ("officeDocument", "word/document2.xml")}),
        "word/document2.xml": word("document", body),
    }
    assert lines(more(docx(paragraph(run("another one"))), parts)) == ["the letter"]
    row = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>'
    names = {"r1": ("worksheet", "worksheets/sheet1.xml"), "r2": ("sharedStrings", "real.xml")}
    parts = {
        "xl/_rels/workbook.xml.rels": links(names),
        "xl/real.xml": f'<sst xmlns="{SHEET}"><si><t>the table</t></si></sst>',
    }
    data = more(xlsx({"A": row}, texts="<si><t>another one</t></si>"), parts)
    assert lines(data)[1] == "row 1: A the table"
