"""The mutants command: the changes it makes, what it reports and how a task explains a survivor."""

from __future__ import annotations

import json
import shutil
import tomllib
from pathlib import Path
from typing import Any

import pytest
from harness_eval.graders import mutants, runners
from harness_eval.graders.__main__ import main
from harness_eval.graders.model import CheckResult, TaskSpec
from harness_eval.graders.mutants import changes_of, mutants_of, report
from harness_eval.graders.spec import TaskSpecError, load_task
from tests.harness_eval.graders.conftest import code_draft, task_dir


def _changes(path: str, text: str, before: str = "") -> set[str]:
    return {item.change for item in changes_of(path, before, text)}


def test_python_changes_come_from_the_syntax_tree() -> None:
    text = (
        '"""A text with 1 < 2 and True."""\n'
        "def f(items, limit):\n"
        "    # 3 < 4 is no code\n"
        "    if limit <= 0 and items:\n"
        "        return None\n"
        "    total = limit - 1\n"
        "    items.sort()\n"
        "    return min(total, 'a b'.strip())\n"
    )
    assert _changes("a.py", text) == {
        "if limit <= 0 and items: => if False:",
        "if limit <= 0 and items: => if limit < 0 and items:",
        "if limit <= 0 and items: => if limit <= 0:",
        "if limit <= 0 and items: => if items:",
        "if limit <= 0 and items: => if limit <= 1 and items:",
        "total = limit - 1 => total = limit + 1",
        "total = limit - 1 => total = limit - 2",
        "total = limit - 1 => total = limit - 0",
        "items.sort() => pass",
        "return min(total, 'a b'.strip()) => return max(total, 'a b'.strip())",
        "return min(total, 'a b'.strip()) => return min(total, 'a b')",
        "return min(total, 'a b'.strip()) => return min(total, \"\".strip())",
    }


def test_typescript_changes_leave_types_and_imports_alone() -> None:
    text = (
        'import { a } from "./a.ts";\n'
        'type Kind = "x" | "y";\n'
        "export function f(value: Map<string, 5>): boolean {\n"
        "  if (!value.size) return true;\n"
        "  value.clear();\n"
        "  return a(value) ?? value.size === 2;\n"
        "}\n"
    )
    assert _changes("a.ts", text) == {
        "if (!value.size) return true; => if (false) return true;",
        "if (!value.size) return true; => if (value.size) return true;",
        "if (!value.size) return true; => if (!value.size) return false;",
        "value.clear(); => ;",
        "return a(value) ?? value.size === 2; => return a(value) || value.size === 2;",
        "return a(value) ?? value.size === 2; => return a(value) ?? value.size !== 2;",
        "return a(value) ?? value.size === 2; => return a(value) ?? value.size === 3;",
        "return a(value) ?? value.size === 2; => return a(value) ?? value.size === 1;",
    }


def test_rust_changes_leave_attributes_and_generics_alone() -> None:
    text = (
        "#[derive(Debug)]\n"
        "pub struct A<T>(T);\n"
        "pub fn f(list: &mut Vec<u8>) -> bool {\n"
        "    if let Some(1) = list.first() { return false; }\n"
        "    if list.len() > 3_usize { list.pop(); }\n"
        "    list.iter().all(|c| *c == b'a' || (0..2).contains(c))\n"
        "}\n"
    )
    found = _changes("a.rs", text)
    assert "if list.len() > 3_usize { list.pop(); } => if false { list.pop(); }" in found
    assert (
        "if list.len() > 3_usize { list.pop(); } => if list.len() >= 3_usize { list.pop(); }"
        in found
    )
    assert (
        "if list.len() > 3_usize { list.pop(); } => if list.len() > 4_usize { list.pop(); }"
        in found
    )
    assert "if list.len() > 3_usize { list.pop(); } => if list.len() > 3_usize { ; }" in found
    line = "list.iter().all(|c| *c == b'a' || (0..2).contains(c))"
    assert f"{line} => list.iter().any(|c| *c == b'a' || (0..2).contains(c))" in found
    assert f"{line} => list.iter().all(|c| *c == b'a' || (0..=2).contains(c))" in found
    assert f"{line} => list.iter().all(|c| *c == b'a')" in found
    assert not [item for item in found if item.startswith(("#", "pub"))]
    assert not [item for item in found if "if false = " in item or "let Some(1) => if" in item]


def test_only_lines_that_the_good_answer_changed_are_changed() -> None:
    before = "def f(a):\n    if a < 1:\n        return 1\n    return 2\n"
    after = before.replace("return 2", "return 3")
    assert _changes("a.py", after, before) == {
        "return 3 => return 4",
        "return 3 => return 2",
    }


def _task(tmp_path: Path, equivalent: str = "", **parts: Any) -> TaskSpec:
    """The good answer has a branch for None, which no test of the task looks at."""
    draft = code_draft()
    draft["good"]["edit"][0]["replace"] = (
        "a + b if a is not None else 0" if parts.get("gap", True) else "a + b"
    )
    folder = task_dir(tmp_path, draft)
    if equivalent:
        (folder / "grader" / "equivalent.toml").write_text(equivalent, encoding="utf-8")
    return load_task(folder)


GAP = "return a + b if a is not None else 0 => return a + b if a is not None else 1"


def _entry(change: str = GAP, file: str = "calc/add.py", reason: str = "None never comes") -> str:
    return f'[[equivalent]]\nfile = "{file}"\nchange = "{change}"\nreason = "{reason}"\n'


def test_a_change_that_no_test_notices_is_reported_with_its_place(tmp_path: Path) -> None:
    (found,) = mutants_of([_task(tmp_path)], workers=4)
    assert found.changes > len(found.survivors) >= 1
    assert GAP in {item.change for item in found.survivors}
    assert not found.passed
    text = report(found)
    assert "calc/add.py:2" in text
    entry = tomllib.loads(text.split("\n", 1)[1])["equivalent"][0]
    assert entry == {"file": "calc/add.py", "change": GAP, "reason": ""}


@pytest.mark.parametrize(
    "change",
    [r"a.replace(/^\d+/, '') => a", r'a(/^\d+$/, "") => b', "f('a') => 'b'", "f('''a''') => 1"],
)
def test_the_printed_entry_can_be_copied_as_it_is(change: str) -> None:
    found = mutants.TaskMutants("t", 1, (mutants.Survivor("a.ts", 7, change, None),), (), ())
    entry = tomllib.loads(report(found).split("\n", 1)[1])["equivalent"][0]
    assert entry == {"file": "a.ts", "change": change, "reason": ""}


def test_a_task_whose_tests_notice_everything_passes(tmp_path: Path) -> None:
    (found,) = mutants_of([_task(tmp_path, gap=False)], workers=4)
    assert (found.changes, found.survivors, found.passed) == (1, (), True)
    assert (
        report(found)
        == "passed  py-add-sum                   1 changes, 0 not noticed, 0 explained"
    )


def test_an_explained_survivor_passes_and_an_entry_for_nothing_does_not(tmp_path: Path) -> None:
    (open_,) = mutants_of([_task(tmp_path / "open")], workers=4)
    entries = "\n".join(_entry(item.change) for item in open_.survivors)
    (closed,) = mutants_of([_task(tmp_path / "closed", entries)], workers=4)
    assert closed.passed
    assert [item.reason for item in closed.survivors] == ["None never comes"] * len(open_.survivors)
    stale = _entry("return a + b => return a - b")
    (left,) = mutants_of([_task(tmp_path / "stale", entries + stale)], workers=4)
    assert not left.passed
    assert "explains nothing: calc/add.py: return a + b => return a - b" in report(left)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "[[equivalent]]\n",
        _entry(reason=" "),
        _entry(file="calc/other.py"),
        _entry(file="../add.py"),
        _entry() + _entry(),
        _entry() + "line = 3\n",
        "equivalent = 1\n",
    ],
)
def test_a_wrong_list_of_explained_changes_is_refused_when_the_task_loads(
    tmp_path: Path, text: str
) -> None:
    folder = task_dir(tmp_path, code_draft())
    (folder / "grader" / "equivalent.toml").write_text(text, encoding="utf-8")
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(folder)


def test_the_list_is_no_test_file_and_reaches_no_run(tmp_path: Path) -> None:
    from harness_eval.graders.run_model import test_files

    assert "equivalent.toml" not in test_files(_task(tmp_path, _entry()))


def test_the_command_has_the_exit_codes_of_the_others(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "root"
    tasks = root / "evals" / "dev" / "tasks"
    task = _task(tasks)
    command = ["mutants", "--root", str(root), "--split", "dev", "--task", task.id]
    assert main([*command, "--json"]) == 1
    (found,) = json.loads(capsys.readouterr().out)
    assert found["task_id"] == task.id
    assert found["passed"] is False
    assert {"file": "calc/add.py", "line": 2, "change": GAP, "reason": None} in found["survivors"]
    entries = "\n".join(_entry(item["change"]) for item in found["survivors"])
    (task.root / "grader" / "equivalent.toml").write_text(entries, encoding="utf-8")
    assert main(command) == 0
    assert main([*command[:-1], "no-such-task"]) == 2
    broken = CheckResult("hidden-tests", "error", "node is not on PATH")
    monkeypatch.setattr(runners, "run_hidden", lambda *_: broken)
    assert main(command) == 2
    assert "node is not on PATH" in capsys.readouterr().err


def test_the_good_answer_itself_must_pass_first(tmp_path: Path) -> None:
    """Otherwise every change would look as if a test had noticed it."""
    draft = code_draft()
    draft["good"]["edit"][0]["replace"] = "a * b"
    task = load_task(task_dir(tmp_path, draft))
    with pytest.raises(TaskSpecError, match="ERR_TASK_GOOD_FAILS: py-add-sum"):
        mutants_of([task], workers=2)


def test_a_text_task_has_no_code_to_change(tmp_path: Path) -> None:
    source = Path(__file__).resolve().parents[4] / "evals/dev/tasks/none-ledger-same-name"
    shutil.copytree(source, tmp_path / "dev/tasks" / source.name)
    assert mutants_of([load_task(tmp_path / "dev/tasks" / source.name)], workers=2) == []
