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


def test_an_option_that_works_and_stands_in_no_help_is_a_problem(tmp_path: Path) -> None:
    """The program takes this one for its own tests. A reader could look it up nowhere."""
    problems = check_help(f"{NAME} daemon serve --look-ms 5\n", PROGRAM, tmp_path)

    assert problems == [f"option --look-ms is not in the help of {NAME} daemon serve"]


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


def test_a_line_that_goes_on_below_is_one_line(tmp_path: Path) -> None:
    good = f"{NAME} run --mode plan \\\n  --project . > said.txt\n{NAME} doctor\n"
    assert check_help(good, PROGRAM, tmp_path) == []

    [problem] = check_help(f"{NAME} run --mode plan \\\n  --no-such-thing x\n", PROGRAM, tmp_path)
    assert "--no-such-thing" in problem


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


def refused(line: str, home: Path) -> str:
    problems = check_help(f"{line}\n", PROGRAM, home)
    assert len(problems) == 1, problems
    return problems[0]


def test_a_word_that_the_program_would_refuse_is_a_problem(tmp_path: Path) -> None:
    """The program reads the line itself: a word too many, one too few, a short option."""
    assert 'does not take "bogus"' in refused(f"{NAME} models bogus", tmp_path)
    assert "needs CHANGE" in refused(f"{NAME} evolve show", tmp_path)
    assert "-Z" in refused(f"{NAME} doctor -Z", tmp_path)
    assert "--mode" in refused(f"{NAME} run --mode", tmp_path)


def test_no_place_of_a_line_hides_a_call(tmp_path: Path) -> None:
    for line in (
        f"{NAME} doctor & {NAME} frobnicate",
        f"{NAME} doctor && FOO=1 {NAME} frobnicate",
        f"{NAME} doctor; {NAME} frobnicate",
        f"FOO=1 {NAME} frobnicate",
    ):
        assert "no such command" in refused(line, tmp_path), line
    assert "own" in refused(f'echo "$({NAME} frobnicate)" | {NAME} run -', tmp_path)


def test_a_line_may_set_a_variable_and_read_or_write_a_file(tmp_path: Path) -> None:
    lines = (
        f"APP_HOME=/x {NAME} doctor",
        f"{NAME} key set my-key < key.txt",
        f"{NAME} doctor --bundle FILE > out.txt 2>&1",
    )
    for line in lines:
        assert check_help(f"{line}\n", PROGRAM, tmp_path) == [], line
