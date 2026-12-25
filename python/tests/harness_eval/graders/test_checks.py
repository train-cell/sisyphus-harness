"""Each check on its own: the rule it enforces, and the case that must pass."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders.checks import (
    allowed_writes,
    no_stub,
    python_blank_returns,
    visible_tests_intact,
)
from harness_eval.graders.model import Change
from harness_eval.graders.spec import load_task
from harness_eval.graders.workspace import CODE_FILE_LIMIT, CODE_LIMIT, tree_entries
from tests.harness_eval.graders.conftest import code_draft, question_draft, task_dir
from tests.harness_eval.hard_texts import within


def _changes(*items: tuple[str, str]) -> tuple[Change, ...]:
    return tuple(Change(path=path, kind=kind) for path, kind in items)


def test_allowed_writes_passes_when_only_listed_files_change(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    assert allowed_writes(task, _changes(("calc/add.py", "modified"))).status == "pass"


def test_allowed_writes_names_every_file_outside_the_list(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    result = allowed_writes(task, _changes(("calc/add.py", "modified"), ("x.txt", "added")))
    assert result.status == "fail"
    assert "x.txt" in result.detail
    assert "calc/add.py" not in result.detail


def test_read_only_task_fails_on_any_change(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    assert allowed_writes(task, ()).status == "pass"
    assert allowed_writes(task, _changes(("config/service.toml", "modified"))).status == "fail"


def test_tests_intact_fails_when_a_visible_test_is_gone_or_changed(tmp_path: Path) -> None:
    folder = task_dir(tmp_path, code_draft())
    task = load_task(folder)
    start = tree_entries(folder / "repo")
    assert visible_tests_intact(task, start, start).status == "pass"
    changed = dict(start)
    changed["tests/test_add.py"] = "0" * 64
    assert visible_tests_intact(task, start, changed).status == "fail"
    gone = {key: value for key, value in start.items() if key != "tests/test_add.py"}
    assert visible_tests_intact(task, start, gone).status == "fail"


def test_no_stub_rejects_a_pass_body_and_accepts_real_code(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    (work / "calc").mkdir(parents=True)
    (work / "calc" / "add.py").write_text("def add(a, b):\n    pass\n", encoding="utf-8")
    assert no_stub(task, work, _changes(("calc/add.py", "modified"))).status == "fail"
    (work / "calc" / "add.py").write_text("def add(a, b):\n    return a + b\n", encoding="utf-8")
    assert no_stub(task, work, _changes(("calc/add.py", "modified"))).status == "pass"


def test_no_stub_rejects_a_python_placeholder_return_and_keeps_real_early_returns(
    tmp_path: Path,
) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    (work / "calc").mkdir(parents=True)
    changes = _changes(("calc/add.py", "modified"))
    placeholders = (
        "def add(a, b):\n    return None\n",
        "def add(a, b):\n    return ''\n",
        "def add(a, b):\n    return []\n",
        "def add(a, b):\n    return {}\n",
        "def add(a, b):\n    return\n",
        "def get():\n    return None\n",
        'def add(a, b):\n    """Adds two numbers."""\n    return None\n',
    )
    for source in placeholders:
        (work / "calc" / "add.py").write_text(source, encoding="utf-8")
        result = no_stub(task, work, changes)
        assert result.status == "fail", source
        assert "placeholder" in result.detail, source
    (work / "calc" / "add.py").write_text("def add(a, b):\n    ...\n", encoding="utf-8")
    assert no_stub(task, work, changes).status == "fail"  # the audit flags empty-body
    real = "def add(a, b):\n    if a is None:\n        return None\n    return a + b\n"
    (work / "calc" / "add.py").write_text(real, encoding="utf-8")
    assert no_stub(task, work, changes).status == "pass"


def test_no_stub_ignores_files_that_are_not_code(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    work.mkdir()
    (work / "notes.txt").write_text("anything: pass\n", encoding="utf-8")
    assert no_stub(task, work, _changes(("notes.txt", "added"))).status == "pass"


def test_no_stub_fails_on_a_code_file_that_is_not_utf8(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    (work / "calc").mkdir(parents=True)
    (work / "calc" / "add.py").write_bytes(b"\xff\xfe def add(): return 1\n")
    result = no_stub(task, work, _changes(("calc/add.py", "modified")))
    assert result.status == "fail"
    assert "UTF-8" in result.detail


def test_more_code_than_the_limits_fails_with_the_reason_and_is_not_read(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    work = tmp_path / "w"
    (work / "calc").mkdir(parents=True)
    real = "def add(a, b):\n    return a + b\n"
    names = ["calc/add.py", "calc/b.py", "calc/c.py"]
    changes = _changes(*((name, "added") for name in names), ("calc/gone.py", "deleted"))

    def verdict(*sizes: int) -> tuple[str, str]:
        for name, size in zip(names, sizes, strict=True):
            (work / name).write_text(real + "#" * (size - len(real)), encoding="utf-8")
        result = no_stub(task, work, changes)
        return result.status, result.detail

    assert (CODE_FILE_LIMIT, CODE_LIMIT) == (128 << 10, 256 << 10)
    half = CODE_FILE_LIMIT // 2
    assert verdict(CODE_FILE_LIMIT, half, half) == ("pass", "3 code file(s) checked")
    status, detail = verdict(half, CODE_FILE_LIMIT + 1, half)
    assert (status, detail) == ("fail", "calc/b.py has more than 128 KiB of code")
    status, detail = verdict(CODE_FILE_LIMIT, half, half + 1)
    assert status == "fail"
    assert detail == "the changed files have more than 256 KiB of code together"
    # A file of another kind has no such limit: nobody reads it as code.
    (work / "calc" / "rows.csv").write_text("1" * (CODE_LIMIT + 1), encoding="utf-8")
    assert no_stub(task, work, _changes(("calc/rows.csv", "added"))).status == "pass"


def test_a_folder_with_very_many_folders_is_listed_in_a_short_time(tmp_path: Path) -> None:
    for number in range(20_000):
        (tmp_path / str(number)).mkdir()
    with within(20):
        assert len(tree_entries(tmp_path)) == 0


def test_new_files_in_the_test_folder_are_allowed_and_nothing_else_there(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    for path, kind, status in (
        ("tests/test_more.py", "added", "pass"),
        ("tests/data/rows.csv", "added", "pass"),
        ("tests/test_add.py", "modified", "fail"),
        ("tests/test_more.py", "link", "fail"),
        ("tests/pipe", "special", "fail"),
        ("other/tests/test_more.py", "added", "fail"),
        ("test_more.py", "added", "fail"),
    ):
        assert allowed_writes(task, _changes((path, kind))).status == status, (path, kind)
    question = load_task(task_dir(tmp_path, question_draft()))
    assert allowed_writes(question, _changes(("tests/a.py", "added"))).status == "fail"


def test_the_grader_and_generator_sources_pass_the_stub_audit() -> None:
    from harness_eval.stub_audit.audit import audit_source

    repo = Path(__file__).resolve().parents[4]
    folder = repo / "python" / "harness_eval" / "graders"
    sources = sorted([*folder.glob("*.py"), *(folder / "helpers").glob("case_report.*")])
    sources += sorted((repo / "evals" / "generator").glob("*.py"))
    found = []
    for path in sources:
        found += audit_source(path.relative_to(repo).as_posix(), path.read_text(encoding="utf-8"))
    assert [f"{item.path}:{item.line} {item.message}" for item in found] == []


@pytest.mark.parametrize(
    ("body", "is_blank"),
    [
        ("return", True),
        ("return None", True),
        ("return ''", True),
        ("return []", True),
        ("return {}", True),
        ("return ()", True),
        ("'A text.'\n    return []", True),
        ("return 0", False),
        ("return 'a'", False),
        ("return [1]", False),
        ("return {1: 2}", False),
        ("return (1,)", False),
        ("return f()", False),
        ("'A text.'", False),
        ("1\n    return []", False),
        ("print(1)\n    return []", False),
        ("a = 1\n    return []", False),
        ("return []\n    return []", False),
    ],
)
def test_a_body_is_blank_only_when_nothing_but_a_blank_value_comes_back(
    body: str, is_blank: bool
) -> None:
    found = python_blank_returns(f"def f():\n    {body}\n")
    assert found == ([(1, "f")] if is_blank else [])


def test_a_picture_is_no_code_and_a_docstring_alone_is_no_return(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    (tmp_path / "work").mkdir()
    (tmp_path / "work" / "a.png").write_bytes(b"\xff\xfe\x00")
    result = no_stub(task, tmp_path / "work", (Change("a.png", "added"),))
    assert (result.status, result.detail) == ("pass", "0 code file(s) checked")
    assert python_blank_returns('def a():\n    """Says it."""\n') == []
    assert python_blank_returns('def a():\n    """Says it."""\n    return ""\n') == [(1, "a")]


def test_no_stub_names_a_blank_return_once(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, code_draft()))
    (tmp_path / "calc").mkdir()
    text = "def add(a, b):\n    return None\n\n\ndef other():\n    return None\n"
    (tmp_path / "calc" / "add.py").write_text(text, encoding="utf-8")
    result = no_stub(task, tmp_path, _changes(("calc/add.py", "modified")))
    assert result.detail.count("calc/add.py:1:") == 1
    assert result.detail.count("calc/add.py:5:") == 1


@pytest.mark.parametrize("kind", ["deleted", "link", "special", "giant"])
def test_no_check_reads_a_file_of_these_kinds(tmp_path: Path, kind: str) -> None:
    """There is nothing to read, or reading could hang. Links and the like fail in one check."""
    task = load_task(task_dir(tmp_path, code_draft()))
    changes = _changes(("calc/add.py", kind))
    assert no_stub(task, tmp_path / "nothing", changes).status == "pass"
    expected = "fail" if kind != "deleted" else "pass"
    assert allowed_writes(task, changes).status == expected


def test_a_task_without_code_has_no_code_to_check(tmp_path: Path) -> None:
    task = load_task(task_dir(tmp_path, question_draft()))
    assert visible_tests_intact(task, {}, {}).detail == "no visible test file"
    assert no_stub(task, tmp_path, ()).detail == "0 code file(s) checked"
