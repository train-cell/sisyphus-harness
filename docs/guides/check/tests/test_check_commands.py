"""A command line of a guide is checked against the real --help of the program."""

from pathlib import Path

from doc_check.brand import BRAND
from doc_check.commands import check_help

REPO = Path(__file__).resolve().parents[4]
NAME = BRAND["command"]
PROGRAM = ["node", str(REPO / "packages/cli/src/bin.ts")]


def test_a_command_with_options_that_its_help_shows_passes(tmp_path: Path) -> None:
    assert check_help(f"{NAME} run --mode plan --project .\n", PROGRAM, tmp_path) == []


def test_an_option_that_the_help_does_not_show_is_a_problem(tmp_path: Path) -> None:
    problems = check_help(f"{NAME} run --no-such-thing x\n", PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "--no-such-thing" in problems[0]


def test_a_command_that_the_program_does_not_have_is_a_problem(tmp_path: Path) -> None:
    problems = check_help(f"{NAME} frobnicate\n", PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "no such command" in problems[0]


def test_a_subcommand_is_found_before_its_positional_words(tmp_path: Path) -> None:
    assert check_help(f"{NAME} models use ollama/NAME\n", PROGRAM, tmp_path) == []


def test_a_line_that_is_not_the_program_is_a_problem(tmp_path: Path) -> None:
    problems = check_help("git status\n", PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "not a command of the program" in problems[0]


def test_comments_and_blank_lines_are_skipped(tmp_path: Path) -> None:
    assert check_help(f"# first\n\n{NAME} doctor\n", PROGRAM, tmp_path) == []


def test_a_pipe_checks_the_part_that_is_the_program(tmp_path: Path) -> None:
    assert check_help(f'echo "hi" | {NAME} run --json -\n', PROGRAM, tmp_path) == []


def test_a_pipe_still_checks_the_options_of_the_program(tmp_path: Path) -> None:
    problems = check_help(f"echo hi | {NAME} run --no-such-thing -\n", PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "--no-such-thing" in problems[0]


def test_a_line_with_a_pipe_and_no_program_is_a_problem(tmp_path: Path) -> None:
    problems = check_help("echo hi | cat\n", PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "not a command of the program" in problems[0]
