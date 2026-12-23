"""The command line returns honest exit codes: 0 pass, 1 fail, 2 could not run."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from harness_eval.graders.__main__ import main
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir

REPO = Path(__file__).resolve().parents[4]


def _run(args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "harness_eval.graders", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
        env={
            "PYTHONPATH": str(REPO / "python"),
            "PATH": "/usr/bin:/bin",
            "PYTHONDONTWRITEBYTECODE": "1",
        },
    )


def test_freeze_without_the_flag_exits_two(tmp_path: Path) -> None:
    result = _run(["freeze", "--root", str(tmp_path)], tmp_path)
    assert result.returncode == 2
    assert "ERR_FROZEN_CONFIRM" in result.stderr


def test_verify_frozen_on_a_missing_suite_exits_two(tmp_path: Path) -> None:
    result = _run(["verify-frozen", "--root", str(tmp_path)], tmp_path)
    assert result.returncode == 2


def test_grade_prints_a_receipt_and_exit_zero_for_a_good_answer(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    work = tmp_path / "work"
    materialize(load_task(folder), load_task(folder).good, work)
    result = _run(["grade", str(folder), str(work)], tmp_path)
    assert result.returncode == 0, result.stderr
    receipt = json.loads(result.stdout)
    assert receipt["verdict"] == "pass"
    assert next(item["name"] for item in receipt["checks"]) == "allowed-writes"


def test_grade_takes_its_folders_as_options_and_a_transcript_file(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    said = tmp_path / "said.txt"
    options = ["grade", "--task", str(folder), "--workspace", str(folder / "repo")]
    for text, code, verdict in (("retry_limit is 5.", 0, "pass"), ("No idea.", 1, "fail")):
        said.write_text(text, encoding="utf-8")
        result = _run([*options, "--transcript", str(said)], tmp_path)
        assert result.returncode == code, result.stderr
        assert json.loads(result.stdout)["verdict"] == verdict
    assert _run(options, tmp_path).returncode == 1  # no answer text is no answer


@pytest.mark.parametrize(
    "args",
    [
        [],
        ["a"],
        ["--task", "a"],
        ["--workspace", "a"],
        ["a", "b", "--task", "c"],
        ["a", "b", "--workspace", "c"],
        ["--task", "a", "--workspace", "b", "c"],
    ],
)
def test_grade_without_two_folders_exits_two(
    capsys: pytest.CaptureFixture[str], args: list[str]
) -> None:
    with pytest.raises(SystemExit) as ended:
        main(["grade", *args])
    said = capsys.readouterr()
    assert (ended.value.code, said.out) == (2, "")
    assert "give the task and the workspace: --task DIR --workspace DIR" in said.err


def test_an_option_has_no_short_form(tmp_path: Path) -> None:
    for command in ("grade", "self-test", "mutants", "verify-frozen", "freeze"):
        for option in ("--ro", "--work", "--i-am"):
            assert _run([command, option, "a"], tmp_path).returncode == 2


def test_a_transcript_that_is_not_text_exits_two(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, question_draft())
    said = tmp_path / "said.txt"
    said.write_bytes(b"\xff\xfe\x00retry_limit 5")
    result = _run(["grade", str(folder), str(folder / "repo"), "--transcript", str(said)], tmp_path)
    assert result.returncode == 2


def test_grade_of_a_missing_task_exits_two(tmp_path: Path) -> None:
    result = _run(["grade", str(tmp_path / "none"), str(tmp_path)], tmp_path)
    assert result.returncode == 2


@pytest.fixture
def suite(tmp_path: Path) -> Path:
    """A root with one Python and one Rust task."""
    tasks = tmp_path / "root" / "evals" / "dev" / "tasks"
    tasks.mkdir(parents=True)
    task_dir(tasks, code_draft())
    shutil.copytree(REPO / "evals/dev/tasks/rs-luhn-validity", tasks / "rs-luhn-validity")
    return tmp_path / "root"


def _self_test(root: Path, *more: str) -> subprocess.CompletedProcess[str]:
    return _run(["self-test", "--root", str(root), "--split", "dev", *more], root)


def test_self_test_json_is_one_document_and_nothing_else(suite: Path) -> None:
    done = _self_test(suite, "--task", "py-add-sum", "--json")
    assert done.returncode == 0, done.stderr
    records = json.loads(done.stdout)
    assert [record["grader_id"] for record in records] == ["py-add-sum"]
    assert records[0]["known_bad_cases"] == 13 + 6


def test_self_test_without_the_compiler_exits_two_and_names_it(suite: Path) -> None:
    """The path of these tests has no rustc. Every answer of the task then is an error."""
    done = _self_test(suite, "--task", "rs-luhn-validity")
    assert done.returncode == 2
    assert "rustc is not on PATH" in done.stderr
    assert "FAILED  rs-luhn-validity" in done.stdout


def test_grade_without_the_compiler_exits_two_and_names_it(suite: Path) -> None:
    task = load_task(suite / "evals/dev/tasks/rs-luhn-validity")
    work = suite / "work"
    materialize(task, task.good, work)
    done = _run(["grade", "--task", str(task.root), "--workspace", str(work)], suite)
    assert done.returncode == 2
    receipt = json.loads(done.stdout)
    assert receipt["verdict"] == "error"
    assert "rustc is not on PATH" in receipt["checks"][-1]["detail"]


def test_verify_frozen_says_what_differs_and_exits_one(tmp_path: Path) -> None:
    folder = tmp_path / "evals" / "frozen"
    folder.mkdir(parents=True)
    (folder / "a.txt").write_text("a\n", encoding="utf-8")
    written = _run(
        ["freeze", "--root", str(tmp_path), "--i-am-changing-the-frozen-suite"], tmp_path
    )
    assert (written.returncode, written.stdout) == (0, "freeze: FROZEN.sha256 written\n")
    same = _run(["verify-frozen"], tmp_path)
    assert (same.returncode, same.stdout) == (0, "verify-frozen: 0 problem(s)\n")
    (folder / "a.txt").write_text("b\n", encoding="utf-8")
    other = _run(["verify-frozen"], tmp_path)
    assert (other.returncode, other.stdout) == (1, "verify-frozen: 1 problem(s)\n")
    assert other.stderr == "changed: a.txt\n"


def test_an_unknown_task_is_an_error_for_every_command_that_takes_one(suite: Path) -> None:
    for command in ("self-test", "mutants"):
        done = _run([command, "--root", str(suite), "--split", "dev", "--task", "no-such"], suite)
        assert done.returncode == 2
        assert "ERR_TASK_SPEC_MISSING" in done.stderr
