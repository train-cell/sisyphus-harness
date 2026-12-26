"""A code block of a guide needs an end that the check can use, and it must fit the language."""

import pytest
from doc_check.blocks import find_blocks
from doc_check.brand import BRAND
from doc_check.model import Outside

PATH = "docs/guide.md"


def test_a_checked_block_is_found_with_its_line_language_end_and_body() -> None:
    marker = "<!-- check: help it needs a model -->"
    text = f'Intro\n\n{marker}\n```bash\nprogram run --mode plan "x"\n```\n'

    blocks, problems = find_blocks(PATH, text)

    assert problems == []
    found = [(b.line, b.language, b.kind, b.arg, b.body) for b in blocks]
    assert found == [(4, "bash", "help", "it needs a model", 'program run --mode plan "x"')]


def test_a_checked_block_without_an_end_is_a_problem() -> None:
    blocks, problems = find_blocks(PATH, "```sh\necho hi\n```\n")

    assert blocks == []
    assert [(p.line, "without an end" in p.text) for p in problems] == [(1, True)]


def test_the_marker_must_stand_directly_above_the_fence() -> None:
    text = "<!-- check: help a template -->\n\n```bash\nprogram doctor\n```\n"

    _, problems = find_blocks(PATH, text)

    assert [(p.line, "without an end" in p.text) for p in problems] == [(3, True)]


def test_a_reason_needs_words() -> None:
    text = "<!-- check: reason -->\n```bash\nprogram pilot\n```\n"

    _, problems = find_blocks(PATH, text)

    assert [(p.line, "reason" in p.text) for p in problems] == [(2, True)]


def test_a_reason_is_kept_and_nothing_is_run() -> None:
    text = '<!-- check: reason needs a real model -->\n```bash\nprogram run "x"\n```\n'

    blocks, problems = find_blocks(PATH, text)

    assert problems == []
    assert [(b.kind, b.arg) for b in blocks] == [("reason", "needs a real model")]


def test_blocks_without_a_checked_language_need_no_end() -> None:
    text = "```text\n+--+\n```\n\n```mermaid\ngraph TD\n```\n\n```\nplain\n```\n"

    assert find_blocks(PATH, text) == ([], [])


def test_each_language_takes_only_the_ends_that_fit_it() -> None:
    text = "<!-- check: schema HookDecision -->\n```bash\nprogram doctor\n```\n"

    _, problems = find_blocks(PATH, text)

    assert [(p.line, "cannot" in p.text) for p in problems] == [(2, True)]


def test_json_and_toml_take_a_parse_or_a_schema_check() -> None:
    text = (
        '<!-- check: parse -->\n```json\n{"a": 1}\n```\n\n'
        "<!-- check: schema HookDecision -->\n```json\n{}\n```\n\n"
        '<!-- check: parse -->\n```toml\nname = "x"\n```\n'
    )

    blocks, problems = find_blocks(PATH, text)

    assert problems == []
    assert [(b.language, b.kind, b.arg) for b in blocks] == [
        ("json", "parse", ""),
        ("json", "schema", "HookDecision"),
        ("toml", "parse", ""),
    ]


def test_an_unknown_end_is_a_problem() -> None:
    _, problems = find_blocks(PATH, "<!-- check: magic -->\n```sh\nx\n```\n")

    assert [(p.line, "unknown" in p.text) for p in problems] == [(2, True)]


def test_a_schema_check_needs_the_name_of_its_type() -> None:
    _, problems = find_blocks(PATH, "<!-- check: schema -->\n```json\n{}\n```\n")

    assert [(p.line, "name" in p.text) for p in problems] == [(2, True)]


def test_a_block_that_is_not_closed_is_a_problem() -> None:
    _, problems = find_blocks(PATH, "<!-- check: reason x -->\n```sh\necho\n")

    assert [(p.line, "not closed" in p.text) for p in problems] == [(2, True)]


def test_greek_words_stay_as_written() -> None:
    text = '<!-- check: run -->\n```bash\necho "Καλημέρα κόσμε"\n```\n'

    blocks, problems = find_blocks(PATH, text)

    assert problems == []
    assert blocks[0].body == 'echo "Καλημέρα κόσμε"'


def test_a_block_body_has_no_closing_newline() -> None:
    text = "<!-- check: run -->\n```sh\necho one\necho two\n```\n"

    blocks, _ = find_blocks(PATH, text)

    assert blocks[0].body == "echo one\necho two"


def test_a_shows_block_after_a_run_block_is_its_expected_output() -> None:
    text = (
        "<!-- check: run exit=0 timeout=60 -->\n```bash\nprogram doctor\n```\n"
        "<!-- check: shows -->\n```text\nReady\n```\n"
    )

    blocks, problems = find_blocks(PATH, text)

    assert problems == []
    assert [(b.kind, b.arg, b.body) for b in blocks] == [
        ("run", "exit=0 timeout=60", "program doctor")
    ]
    assert blocks[0].shows == "Ready"
    assert blocks[0].shows_language == "text"


def test_a_shows_block_with_no_run_block_before_it_is_a_problem() -> None:
    helped = "<!-- check: help a template -->\n```bash\nprogram doctor --help\n```\n"
    shown = "<!-- check: shows -->\n```text\nReady\n```\n"

    _, problems = find_blocks(PATH, helped + shown)

    assert [p.text for p in problems] == ["shows must follow a run block directly"]


def test_an_unmarked_text_block_is_plain_prose() -> None:
    blocks, problems = find_blocks(PATH, "```text\njust words\n```\n")

    assert blocks == []
    assert problems == []


@pytest.mark.parametrize(
    "line",
    [
        f"{BRAND['command']} doctor",
        f"$ {BRAND['command']} doctor",
        "$ rewind last",
        "uv run --offline python -m tool",
        "scripts/check.sh --full",
        "APP_HOME=/x uv run python make.py",
        "node packages/show.ts",
    ],
)
def test_a_command_hides_in_no_block_without_a_language(line: str) -> None:
    """A fence that says no language, or an indented line, was no place that the check looked at."""
    hidden = "a command in a block without a language: write ```bash and give it an end"
    for text in (f"```\n{line}\n```\n", f"```text\n{line}\n```\n"):
        assert [(p.line, p.text) for p in find_blocks(PATH, text)[1]] == [(1, hidden)], text

    indented = f"First this:\n\n    {line}\n\nand then that.\n"
    assert [(p.line, p.text) for p in find_blocks(PATH, indented)[1]] == [(3, hidden)]


@pytest.mark.parametrize(
    "text",
    [
        "```\nnode_modules/   packages\nscripts   of the project\n```\n",
        "```\npassed  one task\n```\n",
        "1. A step\n    node starts here in a paragraph that goes on.\n",
        "<!-- check: help it needs a model -->\n```bash\ntrue\n\n    git status\n```\n",
    ],
)
def test_output_a_tree_of_files_and_words_are_no_command(text: str) -> None:
    assert find_blocks(PATH, text)[1] == []


def test_a_block_of_a_terminal_or_of_javascript_needs_an_end_too() -> None:
    """Another name for the same language is no way around the check."""
    for language in ("console", "shell", "zsh", "js", "javascript"):
        _, problems = find_blocks(PATH, f"```{language}\nprogram doctor\n```\n")

        assert [p.line for p in problems] == [1], language
        assert "without an end" in problems[0].text


def test_a_command_that_is_only_compared_says_why_it_is_not_run() -> None:
    """Each command of a guide is run, or a reader of the marker learns why it is not."""
    blocks, problems = find_blocks(PATH, "<!-- check: help -->\n```bash\nprogram web\n```\n")

    assert blocks == []
    assert [str(problem) for problem in problems] == [
        f"{PATH}:2: help needs words: say why it is not run"
    ]


def test_a_file_that_nobody_may_mark_has_the_ends_of_its_blocks_elsewhere() -> None:
    outside = [Outside(PATH, "json", "", "parse"), Outside(PATH, "bash", "make it", "reason why")]
    text = "```json\n{}\n```\n\n```bash\nmake it now\n```\n"

    blocks, problems = find_blocks(PATH, text, outside)

    assert [(b.language, b.kind, b.arg) for b in blocks] == [
        ("json", "parse", ""),
        ("bash", "reason", "why"),
    ]
    assert problems == []


def test_an_end_elsewhere_is_only_for_its_file_and_its_first_words() -> None:
    text = "```bash\nmake it now\n```\n"

    for outside in (Outside("other.md", "bash", "", "reason x"), Outside(PATH, "bash", "run", "x")):
        blocks, problems = find_blocks(PATH, text, [outside])

        assert blocks == []
        assert "without an end" in problems[0].text


def test_the_marker_in_the_file_counts_before_the_end_elsewhere() -> None:
    text = "<!-- check: reason here -->\n```bash\nmake it\n```\n"

    blocks, _ = find_blocks(PATH, text, [Outside(PATH, "bash", "", "reason there")])

    assert blocks[0].arg == "here"
