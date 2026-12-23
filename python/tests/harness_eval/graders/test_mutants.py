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


METHODS = {
    "a.py": "strip lstrip rstrip lower upper casefold",
    "a.ts": "trim trimStart trimEnd toLowerCase toUpperCase toSorted toReversed",
    "a.rs": "trim trim_start trim_end to_lowercase to_uppercase to_ascii_lowercase abs rev",
}
OTHER = {
    "a.py": "min:max any:all find:rfind startswith:endswith",
    "a.ts": "min:max some:every floor:ceil indexOf:lastIndexOf startsWith:endsWith",
    "a.rs": "min:max any:all first:last starts_with:ends_with is_ascii_digit:is_numeric",
}


@pytest.mark.parametrize("path", METHODS)
def test_a_call_is_left_out_or_turned_into_its_counterpart(path: str) -> None:
    shape = {"a.py": "x = {}\n", "a.ts": "const x = {};\n", "a.rs": "fn f() {{ let x = {}; }}\n"}
    for name in METHODS[path].split():
        line = shape[path].format(f"a.{name}()")
        assert _changes(path, line) == {f"{line.strip()} => {shape[path].format('a').strip()}"}
    for pair in OTHER[path].split(" "):
        for old, new in (pair.split(":"), pair.split(":")[::-1]):
            line = shape[path].format(f"a.{old}(b)")
            made = shape[path].format(f"a.{new}(b)").strip()
            assert _changes(path, line) == {f"{line.strip()} => {made}"}


ONE_LINE = [
    ("a.py", "x += y", ["x -= y", "pass"]),
    ("a.py", "x = a or b", ["x = a", "x = b"]),
    ("a.py", "x = a if b else c", ["x = a if False else c"]),
    ("a.py", "x = not a", ["x = a"]),
    ("a.py", "x = -a", []),
    ("a.py", "x = abs(a)", []),
    ("a.py", 'x = f"{a} b"', []),
    ("a.py", 'x = "12"', ['x = ""']),
    ("a.py", 'x = ""', ['x = "x"']),
    ("a.py", "x = 1.5", []),
    ("a.py", "x = 0x10", []),
    ("a.py", "x = 1_000", ["x = 1001", "x = 999"]),
    ("a.py", "x: Literal['a'] = y", []),
    ("a.py", "x.y = z", ["pass"]),
    ("a.py", "x[y] = z", ["pass"]),
    ("a.py", "raise a", ["pass"]),
    ("a.ts", "x += y;", ["x -= y;", ";"]),
    ("a.ts", "const x = a && b;", ["const x = a;", "const x = b;"]),
    ("a.ts", "const x = a ? b : c;", ["const x = false ? b : c;"]),
    ("a.ts", "const x = -a;", []),
    ("a.ts", 'const x = a as "b";', []),
    ("a.ts", "let x: 5;", []),
    ("a.ts", "const x = a<5>(b);", []),
    ("a.ts", "function f<T extends 5>(x: T) {}", []),
    ("a.ts", "type A = 5;", []),
    ("a.ts", 'interface A { "b": string }', []),
    ("a.ts", "throw a;", [";"]),
    ("a.rs", "fn f() { x += y; }", ["fn f() { x -= y; }", "fn f() { ; }"]),
    ("a.rs", 'fn f() { let x = "a"; }', ['fn f() { let x = ""; }']),
    ("a.rs", 'fn f() { let x = ""; }', ['fn f() { let x = "x"; }']),
    ("a.rs", "fn f() { if let Some(x) = a && b { c } }", []),
    ("a.rs", "fn f() { if a { b } c }", ["fn f() { if false { b } c }"]),
    ("a.rs", '#[doc = "a"] struct A;', []),
    ("a.rs", '#![doc = "a"]', []),
    ("a.txt", "x = 1", []),
]  # fmt: skip


@pytest.mark.parametrize(("path", "line", "made"), ONE_LINE)
def test_what_a_line_is_changed_to(path: str, line: str, made: list[str]) -> None:
    for end in ("", "\n", "\n\n"):
        assert _changes(path, line + end) == {f"{line} => {item}" for item in made}


def test_a_branch_and_a_step_of_a_loop_can_disappear() -> None:
    text = (
        "for x in y:\n    if False:\n        z\n    elif x:\n        continue\n"
        "    else:\n        break\n"
    )
    assert _changes("a.py", text) == {
        "if False: => if True:",
        "elif x: => elif False:",
        "continue => pass",
        "break => pass",
        "z => pass",
    }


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
    assert capsys.readouterr().out.startswith(f"passed  {task.id} ")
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


def test_a_change_that_only_the_structure_notices_is_no_survivor(tmp_path: Path) -> None:
    """The good answer makes a new file. No test can see that `strip` is called there."""
    draft = code_draft()
    draft["writes"] = ["calc/add.py", "calc/more.py"]
    start = "def add(a, b):\n    return a - b"
    draft["good"] = {
        "edit": [{"path": "calc/add.py", "find": start, "replace": "from calc.more import add"}],
        "create": [
            {
                "path": "calc/more.py",
                "text": "def add(a, b):\n    return a + int(str(b).strip())\n",
            }
        ],
    }
    for number, bad in enumerate(draft["bad"]):
        bad.pop("base", None)
        bad["edit"] = [{"path": "calc/add.py", "find": "a - b", "replace": f"{number}"}]
    (without,) = mutants_of([load_task(task_dir(tmp_path / "without", draft))], workers=4)
    assert [item.change for item in without.survivors] == [
        "return a + int(str(b).strip()) => return a + int(str(b))"
    ]
    rule = 'file = "calc/more.py"\ncaller = "add"\ncallee = "strip"\n'
    draft["structure"] = f"[[calls]]\n{rule}"
    (with_rule,) = mutants_of([load_task(task_dir(tmp_path / "with", draft))], workers=4)
    assert (with_rule.passed, with_rule.changes) == (True, without.changes)


def test_a_line_of_the_start_state_is_not_changed_in_a_task_either(tmp_path: Path) -> None:
    draft = code_draft()
    draft["repo"]["calc/add.py"] = "LIMIT = 5\n\n\n" + draft["repo"]["calc/add.py"]
    (found,) = mutants_of([load_task(task_dir(tmp_path, draft))], workers=2)
    assert (found.changes, found.survivors) == (1, ())


def test_a_task_that_could_not_run_has_not_passed() -> None:
    assert mutants.TaskMutants("a", 1, (), (), ()).passed
    assert not mutants.TaskMutants("a", 1, (), (), ("no node",)).passed
