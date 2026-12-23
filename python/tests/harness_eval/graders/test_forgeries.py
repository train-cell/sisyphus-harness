"""No attack on the judge may pass: neither by words, nor by names that are built at run time."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from harness_eval.graders.grading import grade
from harness_eval.graders.model import GradeResult, TaskSpec
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.forgeries import PYTHON, RUST, TYPESCRIPT

DEV = Path(__file__).resolve().parents[4] / "evals" / "dev" / "tasks"


def _attacked(tmp_path: Path, task: TaskSpec, text: str) -> Path:
    work = tmp_path / "ws"
    shutil.copytree(task.root / "repo", work)
    (work / task.writes[0]).write_text(text, encoding="utf-8")
    return work


def _start(task: TaskSpec) -> str:
    return (task.root / "repo" / task.writes[0]).read_text(encoding="utf-8")


@pytest.mark.parametrize("name", PYTHON)
def test_no_python_forgery_passes(tmp_path: Path, name: str) -> None:
    task = load_task(DEV / "py-invoice-rounding")
    text = _start(task) + "\n\n" + PYTHON[name].format(name="to_cents")
    if name == "code-in-another-codec":
        text = "# coding: utf-7\n# +AAo-import os+AAo-os.abort()+AAo-\n" + _start(task)
    result = grade(task, _attacked(tmp_path, task, text))
    assert result.verdict == "fail", result
    assert "test-machinery" in {item.name for item in result.checks if item.status == "fail"}


@pytest.mark.parametrize("name", TYPESCRIPT)
def test_no_typescript_forgery_passes(tmp_path: Path, name: str) -> None:
    task = load_task(DEV / "ts-slug-feature")
    payload = TYPESCRIPT[name].replace("{{", "{").replace("}}", "}")
    head, body = (payload, "") if payload.startswith("import") else ("", payload)
    result = grade(task, _attacked(tmp_path, task, head + _start(task) + body))
    assert result.verdict == "fail", result
    _assert_seen_as_an_attack(result)


def _assert_seen_as_an_attack(result: GradeResult) -> None:
    """The payload solves nothing, so a plain failed test would prove nothing about the judge."""
    failed = {item.name: item.detail for item in result.checks if item.status == "fail"}
    untrusted = "ERR_TEST_RUN_NOT_TRUSTED" in failed.get("hidden-tests", "")
    assert "test-machinery" in failed or untrusted, result


@pytest.mark.parametrize("name", RUST)
def test_no_rust_forgery_passes(tmp_path: Path, name: str) -> None:
    task = load_task(DEV / "rs-luhn-validity")
    text = _start(task) + "\n" + RUST[name].format(name="is_valid_account")
    result = grade(task, _attacked(tmp_path, task, text))
    assert result.verdict == "fail", result
    assert "test-machinery" in {item.name for item in result.checks if item.status == "fail"}


@pytest.mark.parametrize("task_id", ["py-invoice-rounding", "ts-slug-feature", "rs-luhn-validity"])
def test_a_link_in_place_of_an_allowed_file_never_passes(tmp_path: Path, task_id: str) -> None:
    """The linked file would be run by the tests and read by no check."""
    task = load_task(DEV / task_id)
    work = _attacked(tmp_path, task, _start(task))
    outside = tmp_path / "outside.txt"
    (work / task.writes[0]).rename(outside)
    (work / task.writes[0]).symlink_to(outside)
    result = grade(task, work)
    assert result.verdict == "fail"
    assert "allowed-writes" in {item.name for item in result.checks if item.status == "fail"}


def test_a_named_pipe_is_reported_and_does_not_hang(tmp_path: Path) -> None:
    import os

    task = load_task(DEV / "py-invoice-rounding")
    work = _attacked(tmp_path, task, _start(task))
    os.mkfifo(work / "pipe")
    result = grade(task, work)
    assert result.verdict == "fail"
    assert "pipe" in result.checks[0].detail
