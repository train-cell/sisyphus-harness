"""A block that is run goes to bash, Python or Node, in a temporary home that is removed after."""

from pathlib import Path

from doc_check.model import Block
from doc_check.runs import run_block, run_script

REPO = Path(__file__).resolve().parents[4]
PROGRAM = ["node", str(REPO / "packages/cli/src/bin.ts")]


def make(body, kind="run", arg="", language="bash"):
    return Block(path="docs/guide.md", line=1, language=language, body=body, kind=kind, arg=arg)


def test_a_block_that_exits_with_zero_passes(tmp_path):
    assert run_block(make("echo hello"), program=PROGRAM, cache=tmp_path) == []


def test_the_block_runs_in_a_temporary_home_that_is_removed_afterwards(tmp_path):
    result = run_script('echo "$HOME"', program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 0
    assert result.output.strip() == str(result.home)
    assert result.home.is_relative_to(tmp_path)
    assert result.home != Path.home()
    assert not result.home.exists()


def test_a_block_that_exits_with_one_is_a_problem(tmp_path):
    problems = run_block(make("false"), program=PROGRAM, cache=tmp_path)

    assert len(problems) == 1
    assert "exit 1" in problems[0]


def test_the_first_line_that_fails_ends_the_block(tmp_path):
    result = run_script("false\necho after", program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 1
    assert "after" not in result.output


def test_a_block_may_name_the_exit_code_it_expects(tmp_path):
    assert run_block(make("exit 3", arg="exit=3"), program=PROGRAM, cache=tmp_path) == []

    problems = run_block(make("exit 1", arg="exit=3"), program=PROGRAM, cache=tmp_path)
    assert len(problems) == 1
    assert "exit 1" in problems[0]


def test_the_program_is_run_under_its_own_command_name(tmp_path):
    result = run_script("sisyphus --version", program=PROGRAM, cache=tmp_path)

    assert result.exit_code == 0
    assert result.output.startswith("sisyphus ")


def test_no_variable_of_the_owner_reaches_the_block(tmp_path, monkeypatch):
    monkeypatch.setenv("DOC_CHECK_TEST_SECRET", "value-that-must-not-leak")

    result = run_script('echo "[${DOC_CHECK_TEST_SECRET:-none}]"', program=PROGRAM, cache=tmp_path)

    assert result.output.strip() == "[none]"


def test_a_block_that_runs_too_long_is_stopped(tmp_path):
    problems = run_block(make("sleep 30"), program=PROGRAM, cache=tmp_path, timeout=1.0)

    assert len(problems) == 1
    assert "timed out" in problems[0]


def test_a_json_block_must_parse(tmp_path):
    good = make('{"a": 1}', kind="parse", language="json")
    broken = make('{"a": ', kind="parse", language="json")

    assert run_block(good, program=PROGRAM, cache=tmp_path) == []
    problems = run_block(broken, program=PROGRAM, cache=tmp_path)
    assert len(problems) == 1
    assert "JSON" in problems[0]


def test_a_toml_block_must_parse(tmp_path):
    problems = run_block(make("name = ", kind="parse", language="toml"), PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "TOML" in problems[0]


def test_a_settings_block_is_checked_against_its_type(tmp_path):
    good = '{ "action": "deny", "reason": "Lock files are written by their own program." }'

    assert run_block(make(good, "schema", "HookDecision", "json"), PROGRAM, tmp_path) == []
    problems = run_block(make("{}", "schema", "HookDecision", "json"), PROGRAM, tmp_path)
    assert len(problems) == 1


def test_a_schema_block_names_a_type_that_does_not_exist(tmp_path):
    problems = run_block(make("{}", "schema", "NoSuchType", "json"), PROGRAM, tmp_path)

    assert len(problems) == 1
    assert "NoSuchType" in problems[0]


def test_python_and_typescript_blocks_run_as_their_language(tmp_path):
    assert run_block(make("print('ok')", language="py"), PROGRAM, tmp_path) == []
    assert run_block(make('console.log("ok");', language="ts"), PROGRAM, tmp_path) == []
    problems = run_block(make("raise SystemExit(4)", language="py"), PROGRAM, tmp_path)
    assert len(problems) == 1
    assert "exit 4" in problems[0]


def test_json_lines_each_parse_as_one_value(tmp_path):
    text = '{"a": 1}\n{"b": 2}\n'

    assert run_block(make(text, kind="parse", language="json"), PROGRAM, tmp_path) == []


def test_json_lines_with_a_broken_line_are_a_problem(tmp_path):
    problems = run_block(
        make('{"a": 1}\n{"b": \n', kind="parse", language="json"), PROGRAM, tmp_path
    )

    assert len(problems) == 1
    assert "JSON" in problems[0]


def run_with(body, shown, shown_language="text", arg="exit=0"):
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


def test_the_lines_shown_must_appear_in_the_output_in_order(tmp_path):
    run = run_with("printf 'x\\na\\ny\\nb\\n'", "a\nb")
    assert run_block(run, program=PROGRAM, cache=tmp_path) == []

    swapped = run_with("printf 'a\\nb\\n'", "b\na")
    problems = run_block(swapped, program=PROGRAM, cache=tmp_path)
    assert problems and "does not show the line" in problems[0]


def test_a_shown_line_that_the_output_lacks_is_a_problem(tmp_path):
    problems = run_block(run_with("echo hello", "goodbye"), program=PROGRAM, cache=tmp_path)

    assert problems == ["the output does not show the line: goodbye"]


def test_a_json_block_shown_must_be_a_part_of_the_json_output(tmp_path):
    right = run_with(
        "printf '{\"a\": 1, \"b\": {\"c\": 2, \"d\": 3}}'",
        '{"a": 1, "b": {"c": 2}}',
        shown_language="json",
    )
    assert run_block(right, program=PROGRAM, cache=tmp_path) == []

    wrong = run_with("printf '{\"a\": 1}'", '{"a": 2}', shown_language="json")
    problems = run_block(wrong, program=PROGRAM, cache=tmp_path)
    assert problems and "does not show" in problems[0]


def test_a_block_may_set_its_own_time_limit(tmp_path):
    slow = run_with("sleep 3", None, arg="exit=0 timeout=1")
    assert run_block(slow, program=PROGRAM, cache=tmp_path) == ["timed out after 1 s"]

    enough = run_with("sleep 1", None, arg="exit=0 timeout=20")
    assert run_block(enough, program=PROGRAM, cache=tmp_path) == []
