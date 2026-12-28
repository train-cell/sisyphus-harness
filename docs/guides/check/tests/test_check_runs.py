"""A block that is run goes to bash, Python or Node, in a temporary home that is removed after."""

import os
import re
import signal
import subprocess
import time
import tomllib
from dataclasses import replace
from pathlib import Path

import pytest
from doc_check.brand import BRAND
from doc_check.home import new_home, remove_home
from doc_check.model import Block
from doc_check.runs import run_block, run_script

REPO = Path(__file__).resolve().parents[4]
NAME = BRAND["command"]
PROGRAM = ["node", str(REPO / "packages/cli/src/bin.ts")]


def make(body: str, kind: str = "run", arg: str = "", language: str = "bash") -> Block:
    return Block(path="docs/guide.md", line=1, language=language, body=body, kind=kind, arg=arg)


def test_a_block_that_exits_with_zero_passes(tmp_path: Path) -> None:
    assert run_block(make("echo hello"), program=PROGRAM, cache=tmp_path) == []


def test_the_block_runs_in_a_temporary_home_that_is_removed_afterwards(tmp_path: Path) -> None:
    result = run_script('echo "$HOME"', program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 0
    assert result.output.strip() == str(result.home)
    assert result.home.is_relative_to(tmp_path)
    assert result.home != Path.home()
    assert not result.home.exists()


def test_a_block_that_exits_with_one_is_a_problem(tmp_path: Path) -> None:
    problems = run_block(make("false"), program=PROGRAM, cache=tmp_path)

    assert len(problems) == 1
    assert "exit 1" in problems[0]


def test_the_first_line_that_fails_ends_the_block(tmp_path: Path) -> None:
    result = run_script("false\necho after", program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 1
    assert "after" not in result.output


def test_a_block_may_name_the_exit_code_it_expects(tmp_path: Path) -> None:
    assert run_block(make("exit 3", arg="exit=3"), program=PROGRAM, cache=tmp_path) == []

    problems = run_block(make("exit 1", arg="exit=3"), program=PROGRAM, cache=tmp_path)
    assert len(problems) == 1
    assert "exit 1" in problems[0]


def test_the_program_is_run_under_its_own_command_name(tmp_path: Path) -> None:
    result = run_script(f"{NAME} --version", program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 0
    assert result.output.startswith(f"{NAME} ")


def test_the_command_name_works_at_every_place_of_a_line(tmp_path: Path) -> None:
    """As in a shell: after `&&`, in a pipe, in `$(...)`, and in a script that the block starts."""
    lines = (
        f"cd tmp && {NAME} --version",
        f"true | {NAME} --version | cat",
        f'echo "$({NAME} --version)"',
        f"bash -c '{NAME} --version'",
    )
    for line in lines:
        result = run_script(line, program=PROGRAM, cache=tmp_path)
        assert result.output.startswith(f"{NAME} "), f"{line}: {result.output}"


def test_no_variable_of_the_owner_reaches_the_block(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DOC_CHECK_TEST_SECRET", "value-that-must-not-leak")

    result = run_script('echo "[${DOC_CHECK_TEST_SECRET:-none}]"', program=PROGRAM, cache=tmp_path)

    assert result.output.strip() == "[none]"


@pytest.mark.parametrize(
    ("language", "body"),
    [
        ("bash", 'test "$HARNESS_KERNEL_BIN" = {!r}'),
        ("python", "import os; assert os.environ['HARNESS_KERNEL_BIN'] == {!r}"),
        ("js", "if (process.env.HARNESS_KERNEL_BIN !== {!r}) process.exit(1);"),
        # What the program itself takes, which asks the build folders only when nobody says it.
        (
            "ts",
            "const {{ kernelBinary }} = await import({program!r});\n"
            "if (![{!r}, null].includes(kernelBinary(process.env))) process.exit(1);",
        ),
    ],
)
def test_every_block_gets_the_kernel_that_keeps_keys_in_memory(
    tmp_path: Path, language: str, body: str
) -> None:
    """The one of a release keeps them in the keychain of whoever runs this, whatever the home."""
    kernel = str(REPO / ".cache/target/debug/harness-kernel")
    text = body.format(kernel, program=str(REPO / "packages/cli/src/kernel.ts"))

    assert run_block(make(text, language=language), PROGRAM, tmp_path) == []


def test_a_block_that_runs_too_long_is_stopped(tmp_path: Path) -> None:
    problems = run_block(make("sleep 30"), program=PROGRAM, cache=tmp_path, timeout=1.0)

    assert len(problems) == 1
    assert "timed out" in problems[0]


def test_a_json_block_must_parse(tmp_path: Path) -> None:
    good = make('{"a": 1}', kind="parse", language="json")
    broken = make('{"a": ', kind="parse", language="json")

    assert run_block(good, program=PROGRAM, cache=tmp_path) == []
    problems = run_block(broken, program=PROGRAM, cache=tmp_path)
    assert len(problems) == 1
    assert "JSON" in problems[0]


def test_a_toml_block_must_parse(tmp_path: Path) -> None:
    problems = run_block(make("name = ", kind="parse", language="toml"), PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "TOML" in problems[0]


def test_a_settings_block_is_checked_against_its_type(tmp_path: Path) -> None:
    good = '{ "action": "deny", "reason": "Lock files are written by their own program." }'

    assert run_block(make(good, "schema", "HookDecision", "json"), PROGRAM, tmp_path) == []
    problems = run_block(make("{}", "schema", "HookDecision", "json"), PROGRAM, tmp_path)
    assert len(problems) == 1


def test_a_schema_block_names_a_type_that_does_not_exist(tmp_path: Path) -> None:
    problems = run_block(make("{}", "schema", "NoSuchType", "json"), PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "NoSuchType" in problems[0]


def test_python_and_typescript_blocks_run_as_their_language(tmp_path: Path) -> None:
    assert run_block(make("print('ok')", language="py"), PROGRAM, tmp_path) == []
    assert run_block(make('console.log("ok");', language="ts"), PROGRAM, tmp_path) == []
    problems = run_block(make("raise SystemExit(4)", language="py"), PROGRAM, tmp_path)
    assert len(problems) == 1
    assert "exit 4" in problems[0]


def test_json_lines_each_parse_as_one_value(tmp_path: Path) -> None:
    text = '{"a": 1}\n{"b": 2}\n'

    assert run_block(make(text, kind="parse", language="json"), PROGRAM, tmp_path) == []


def test_json_lines_with_a_broken_line_are_a_problem(tmp_path: Path) -> None:
    problems = run_block(
        make('{"a": 1}\n{"b": \n', kind="parse", language="json"), PROGRAM, tmp_path
    )

    assert len(problems) == 1
    assert "JSON" in problems[0]


def run_with(
    body: str, shown: str | None, shown_language: str = "text", arg: str = "exit=0"
) -> Block:
    return Block(
        path="docs/guide.md",
        line=1,
        language="bash",
        body=body,
        kind="run",
        arg=arg,
        shows=shown,
        shows_language=shown_language,
    )


def test_the_lines_shown_must_appear_in_the_output_in_order(tmp_path: Path) -> None:
    run = run_with("printf 'x\\na\\ny\\nb\\n'", "a\nb")
    assert run_block(run, program=PROGRAM, cache=tmp_path) == []

    swapped = run_with("printf 'a\\nb\\n'", "b\na")
    problems = run_block(swapped, program=PROGRAM, cache=tmp_path)
    assert problems and "does not show the line" in problems[0]


def test_a_shown_line_that_the_output_lacks_is_a_problem(tmp_path: Path) -> None:
    problems = run_block(run_with("echo hello", "goodbye"), program=PROGRAM, cache=tmp_path)

    assert problems == ["the output does not show the line: goodbye"]


def test_a_json_block_shown_must_be_a_part_of_the_json_output(tmp_path: Path) -> None:
    right = run_with(
        'printf \'{"a": 1, "b": {"c": 2, "d": 3}}\'',
        '{"a": 1, "b": {"c": 2}}',
        shown_language="json",
    )
    assert run_block(right, program=PROGRAM, cache=tmp_path) == []

    wrong = run_with("printf '{\"a\": 1}'", '{"a": 2}', shown_language="json")
    problems = run_block(wrong, program=PROGRAM, cache=tmp_path)
    assert problems and "does not show" in problems[0]


def test_a_block_may_set_its_own_time_limit(tmp_path: Path) -> None:
    slow = run_with("sleep 3", None, arg="exit=0 timeout=1")
    assert run_block(slow, program=PROGRAM, cache=tmp_path) == ["timed out after 1 s"]

    enough = run_with("sleep 1", None, arg="exit=0 timeout=20")
    assert run_block(enough, program=PROGRAM, cache=tmp_path) == []


def shown(body: str, lines: str) -> Block:
    return replace(make(body), shows=lines)


def test_dots_in_a_shown_line_stand_for_what_differs_from_run_to_run(tmp_path: Path) -> None:
    body = "echo 'Run run-7f3a: done in 4.2 s'"

    assert run_block(shown(body, "Run …: done in … s"), PROGRAM, tmp_path) == []
    problems = run_block(shown(body, "Run …: failed in … s"), PROGRAM, tmp_path)
    assert problems == ["the output does not show the line: Run …: failed in … s"]


def test_a_shown_line_without_dots_has_to_be_the_whole_line(tmp_path: Path) -> None:
    problems = run_block(shown("echo 'done, or not (.*)'", "done"), PROGRAM, tmp_path)

    assert problems == ["the output does not show the line: done"]


def test_a_line_of_dots_alone_leaves_lines_out(tmp_path: Path) -> None:
    body = "printf 'one\\ntwo\\nthree\\n'"

    assert run_block(shown(body, "one\n…\nthree"), PROGRAM, tmp_path) == []
    assert run_block(shown(body, "three\n…\none"), PROGRAM, tmp_path) != []


def test_a_javascript_block_runs_as_a_module(tmp_path: Path) -> None:
    block = make("export const two = 2;\nprocess.exit(two);", language="js", arg="exit=2")

    assert run_block(block, PROGRAM, tmp_path) == []


def test_the_home_has_the_folder_name_of_the_brand(tmp_path: Path) -> None:
    """The name of the folder is in brand.toml alone, so a new name needs no change here."""
    brand = tomllib.loads((REPO / "brand.toml").read_text(encoding="utf-8"))

    result = run_script('echo "$APP_HOME"', program=PROGRAM, cache=tmp_path)

    assert result.output.strip() == str(result.home / brand["home_dir"])


def test_a_block_may_run_in_the_checkout_with_a_home_of_its_own(tmp_path: Path) -> None:
    """For a command that only reads the repository. The home stays a temporary one."""
    block = make('test -f brand.toml && test "$HOME" != "$PWD"', arg="at=checkout")

    assert run_block(block, PROGRAM, tmp_path) == []
    assert run_block(make("test -f brand.toml"), PROGRAM, tmp_path) != []
    script = make(
        "import os; assert os.path.exists('brand.toml')", arg="at=checkout", language="py"
    )
    assert run_block(script, PROGRAM, tmp_path) == []


def test_a_home_has_a_short_path_so_that_the_program_can_open_its_socket() -> None:
    """A socket may have a path of 103 bytes, and the demo adds 40 to the folder for short files."""
    home = new_home()
    try:
        assert (home / "tmp").resolve() == home / "tmp"
        assert len(str(home / "tmp")) + 40 <= 103
    finally:
        remove_home(home)


def test_a_word_that_the_marker_does_not_know_is_a_problem(tmp_path: Path) -> None:
    problems = run_block(make("true", arg="at=home"), PROGRAM, tmp_path)

    assert problems == ["the marker knows exit=N, timeout=S and at=checkout, and not at=home"]


def test_a_program_that_a_block_leaves_at_work_is_ended_and_named(tmp_path: Path) -> None:
    """Whoever runs the check has not asked for a server that stays. Its number is written down."""
    quiet = "sleep 61.0317 >/dev/null 2>&1 </dev/null &"
    for start in (quiet, f"(set -m; {quiet})", f"cd tmp; nohup {quiet}"):
        problems = run_block(make(f"{start}\necho done"), PROGRAM, tmp_path)

        assert problems == ["it leaves a program at work: sleep 61.0317"], start
    assert "sleep 61.0317" not in _names("sleep")


def test_a_program_that_has_cut_itself_loose_is_named_and_not_ended() -> None:
    """Nothing proves that it is ours: a person may look into this home too. So its number stands
    there, and whoever reads it decides."""
    loose = """
import subprocess as s
none = s.DEVNULL
s.Popen(["sleep", "61.0411"], stdin=none, stdout=none, stderr=none, start_new_session=True)
"""
    problems = run_block(make(loose, language="python"), PROGRAM, None)

    assert len(problems) == 1, problems
    found = re.fullmatch(
        r"it leaves a program at work: sleep 61\.0411 \(it is still there, as (\d+)\)", problems[0]
    )
    assert found is not None, problems
    os.kill(int(found[1]), signal.SIGTERM)


def test_the_kernel_of_a_block_ends_with_its_home_and_is_no_problem() -> None:
    """The program starts it, and it would wait half an hour for the next command."""
    result = run_script(f"{NAME} flags set tools.recall on", PROGRAM, None)

    assert result.exit_code == 0, result.output
    assert result.left == ()
    assert not result.home.exists()
    patience = time.monotonic() + 30
    while _names(result.home.name) and time.monotonic() < patience:
        time.sleep(0.2)
    assert _names(result.home.name) == []


def _names(part: str) -> list[str]:
    listed = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True, check=True)
    return [line for line in listed.stdout.splitlines() if part in line]


@pytest.mark.parametrize("limit", ["0", "901", "99999999999"])
def test_no_block_takes_the_time_of_the_whole_check(tmp_path: Path, limit: str) -> None:
    problems = run_block(make("true", arg=f"timeout={limit}"), PROGRAM, tmp_path)

    assert problems == [f"a block may take 1 to 900 s, and not {limit}"]


def test_a_shown_yes_is_no_number(tmp_path: Path) -> None:
    """For Python 1 is the same as true. Whoever reads the guide sees two different answers."""
    for output, wanted in (('{"on": 1}', '{"on": true}'), ('{"on": false}', '{"on": 0}')):
        block = run_with(f"echo '{output}'", wanted, shown_language="json")
        assert run_block(block, PROGRAM, tmp_path) != [], output
