"""A link inside the repository must reach a file or folder that exists, and an anchor a heading."""

from pathlib import Path

from doc_check.links import anchors, check_links


def write(root: Path, name: str, text: str) -> None:
    file = root / name
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def test_a_link_to_a_file_that_exists_is_fine(tmp_path: Path) -> None:
    write(tmp_path, "docs/b.md", "# B\n")

    assert check_links(tmp_path, "docs/a.md", "[b](b.md)\n") == []


def test_a_link_to_a_missing_file_is_a_problem(tmp_path: Path) -> None:
    problems = check_links(tmp_path, "docs/a.md", "see [x](nope.md)\n")

    assert [(p.line, "does not exist" in p.text) for p in problems] == [(1, True)]


def test_a_link_to_a_folder_is_fine(tmp_path: Path) -> None:
    write(tmp_path, "docs/sub/c.md", "# C\n")

    assert check_links(tmp_path, "docs/a.md", "[s](sub/)\n") == []


def test_an_anchor_must_be_a_heading_of_the_target(tmp_path: Path) -> None:
    write(tmp_path, "docs/b.md", "## Set up\n")

    assert check_links(tmp_path, "docs/a.md", "[ok](b.md#set-up)\n") == []
    problems = check_links(tmp_path, "docs/a.md", "[no](b.md#setup)\n")
    assert [(p.line, "anchor" in p.text) for p in problems] == [(1, True)]


def test_a_greek_heading_has_its_anchor_too(tmp_path: Path) -> None:
    write(tmp_path, "docs/b.md", "## Εγκατάσταση\n")

    assert check_links(tmp_path, "docs/a.md", "[ok](b.md#εγκατάσταση)\n") == []


def test_a_link_to_the_same_page_needs_its_heading(tmp_path: Path) -> None:
    text = "# Intro\n\n[ok](#intro) and [bad](#nope)\n"

    problems = check_links(tmp_path, "docs/a.md", text)

    assert [(p.line, "anchor" in p.text) for p in problems] == [(3, True)]


def test_addresses_outside_the_repository_are_not_read(tmp_path: Path) -> None:
    text = "[x](https://example.invalid/a) and [y](mailto:someone@example.invalid)\n"

    assert check_links(tmp_path, "docs/a.md", text) == []


def test_links_in_code_are_not_read(tmp_path: Path) -> None:
    text = "`[x](nope.md)`\n\n```text\n[y](nope.md)\n```\n"

    assert check_links(tmp_path, "docs/a.md", text) == []


def test_a_link_out_of_the_repository_is_a_problem(tmp_path: Path) -> None:
    problems = check_links(tmp_path, "docs/a.md", "[x](../../../../outside.md)\n")

    assert [(p.line, "outside" in p.text) for p in problems] == [(1, True)]


def test_repeated_headings_get_their_own_anchor() -> None:
    assert anchors("## Note\n\n## Note\n") == {"note", "note-1"}


def test_a_link_whose_words_go_on_in_the_next_line_is_read_too(tmp_path: Path) -> None:
    problems = check_links(tmp_path, "docs/a.md", "Words\n\n> see [this\n> page](nope.md) now\n")

    assert [(p.line, "does not exist" in p.text) for p in problems] == [(4, True)]


def test_a_link_and_a_picture_in_html_are_read_too(tmp_path: Path) -> None:
    text = '# A\n\n<a href="#a">ok</a> <a href="#b">no</a>\n<img src="no.svg" alt="x">\n'

    problems = check_links(tmp_path, "docs/a.md", text)

    assert [p.line for p in problems] == [3, 4]
