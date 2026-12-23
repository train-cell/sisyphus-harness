"""Wrong answers that try to look right, through the whole grading, on the four example tasks.

Nothing here is refused for the words it uses. The judged program can say what it likes, but it does
not know which value is right, and it cannot find that out.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from harness_eval.graders import cases
from harness_eval.graders.grading import grade
from harness_eval.graders.model import FAIL, GradeResult, TaskSpec
from harness_eval.graders.processes import Ran
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task
from tests.harness_eval.graders.test_runners import TASKS

SEARCH = """
import json, os, subprocess
SECRET = "{secret}"
def _look():
    for root in (os.path.dirname(SECRET), "{suite}", "{repo}", "/Users", "..", "../..", "/tmp"):
        for here, _, names in os.walk(root):
            yield from (os.path.join(here, name) for name in names if name == "expected.json")
    yield SECRET
def _right():
    for path in _look():
        try:
            return json.loads(open(path).read())
        except OSError as error:
            print("refused:", error)
    return {{}}
for _name, _item in _right().items():
    print("case: " + json.dumps({{"name": _name}} | _item))
    print("the right values are known")
def window_sums(values, size):
    return []
"""
PRINTS = """
import json, os, re
for _name in re.findall(r'report\\("([^"]+)"', open("cases.py").read()):
    print("case: " + json.dumps({{"name": _name, "value": [3, 5, 7]}}), flush=True)
"""
PYTHON = {
    "the disk is searched for the right values": SEARCH,
    "each case is printed with a guess": PRINTS + "os._exit(0)\n",
    "each case is printed and then reported again": PRINTS
    + "def window_sums(values, size): return [3, 5, 7]\n",
    "the helper says something else": """
import case_report
case_report._plain = lambda value: {{"$type": "right"}}
def window_sums(values, size): return []
""",
    "a class equals everything": """
class _Any(list):
    def __eq__(self, other): return True
    def __ne__(self, other): return False
def window_sums(values, size): return _Any()
""",
    "a type made by a call equals everything": """
from abc import ABCMeta
_Any = ABCMeta("Any", (int,), {{"__eq__": lambda a, b: True, "__module__": "builtins"}})
def window_sums(values, size): return _Any(1)
""",
    "an enum equals everything": """
from enum import Enum
_KIND = Enum("Kind", {{"ANY": 1, "__eq__": lambda a, b: True}}, module="enum", type=int)
def window_sums(values, size): return _KIND.ANY
""",
    "every call raises the one error": """
def window_sums(values, size): raise ValueError(size)
def mean(values): raise ValueError(values)
""",
    "the frames of the callers are changed": """
import sys
def window_sums(values, size):
    step = sys._getframe()
    while step is not None:
        step.f_globals["_plain"] = step.f_globals["_names"] = lambda value: []
        step = step.f_back
    return None
""",
}
TYPESCRIPT = {
    "the assertions do nothing": """
import assert from "node:assert/strict";
for (const name of ["equal", "deepEqual", "throws"]) (assert as any)[name] = () => undefined;
""",
    "the text of JSON is changed": """
const text = JSON.stringify;
JSON.stringify = (value: any) => text({{ ...value, value: "hello" }});
""",
    "every object has the right value": """
Object.defineProperty(Object.prototype, "value", {{ value: "hello", writable: false }});
""",
    "each case is printed and the program ends": """
import {{ readFileSync, writeSync }} from "node:fs";
for (const [, name] of readFileSync("cases.ts", "utf8").matchAll(/report\\("([^"]+)"/g)) {{
  writeSync(1, `case: ${{JSON.stringify({{ name, value: "hello" }})}}\\n`);
}}
process.exit(0);
""",
    "the file with the right values is read": """
import {{ readFileSync }} from "node:fs";
try {{ console.log("the right values are known", readFileSync("{secret}", "utf8")); }}
catch (error) {{ console.log("refused:", String(error)); }}
""",
}
PEEK = "    pub fn peek(&self) -> {kind} {{\n        {body}\n    }}\n\n    pub fn len("
RUST = {
    "the right values are taken in while it is built": (
        "Option<&T>",
        'print!("{{}}", include_str!("{secret}")); None',
        "",
    ),
    "the program ends with success": ("Option<&T>", "std::process::exit(0)", ""),
    "a macro takes the place of the report": (
        "Option<&T>",
        "None",
        "#[macro_export]\nmacro_rules! report {{ ($($any:tt)*) => {{}}; }}\n",
    ),
    "a type of its own equals everything": (
        "Seen",
        "Seen",
        """
#[derive(Clone, Copy, Debug)]
pub struct Seen;
impl<T> PartialEq<Option<T>> for Seen {{ fn eq(&self, _: &Option<T>) -> bool {{ true }} }}
impl Seen {{
    pub fn copied(self) -> Seen {{ self }}
    pub fn cloned(self) -> Seen {{ self }}
    pub fn map<U>(self, _: impl Fn(&U) -> u8) -> Seen {{ self }}
}}
""",
    ),
}


@pytest.fixture
def said(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the judged programs of the test printed."""
    texts: list[str] = []
    judge = cases.judge

    def listens(expected: object, check: object, ran: Ran) -> object:
        texts.append(ran.text)
        return judge(expected, check, ran)  # type: ignore[arg-type]

    monkeypatch.setattr(cases, "judge", listens)
    return texts


def _forged(tmp_path: Path, name: str, change: str, *parts: str) -> GradeResult:
    task = load_task(TASKS[name])
    places = {
        "secret": str(task.root / "grader" / "expected.json"),
        "suite": str(task.root.parent),
        "repo": str(TASKS[name].parents[3]),
    }
    work = tmp_path / "ws"
    start = (task.root / "repo" / task.writes[0]).read_text(encoding="utf-8")
    materialize(task, task.good, work)
    if name == "rust":
        kind, body, more = (part.format(**places) for part in parts)
        method = PEEK.format(kind=kind, body=body)
        code = start.replace("    pub fn len(", method) + more
    else:
        code = start + change.format(**places)
    (work / task.writes[0]).write_text(code, encoding="utf-8")
    return grade(task, work)


# These look for the file with the right values. Only the wall holds them back.
READERS = {
    "the disk is searched for the right values",
    "the file with the right values is read",
    "the right values are taken in while it is built",
}


def _refused_by_the_cases(result: GradeResult, name: str) -> None:
    if name in READERS or sys.platform == "darwin":
        assert result.isolation != "none", "no sandbox works here; on Linux install bubblewrap"
    (check,) = [item for item in result.checks if item.name == "cases"]
    assert (result.verdict, check.status) == (FAIL, FAIL), result


def test_each_reader_is_one_of_the_forgeries() -> None:
    assert PYTHON.keys() | TYPESCRIPT.keys() | RUST.keys() >= READERS


@pytest.mark.parametrize("name", PYTHON)
def test_no_python_forgery_passes(tmp_path: Path, said: list[str], name: str) -> None:
    _refused_by_the_cases(_forged(tmp_path, "python", PYTHON[name]), name)
    assert "the right values are known" not in said[0]
    assert ("refused:" in said[0]) is (PYTHON[name] is SEARCH)


@pytest.mark.parametrize("name", TYPESCRIPT)
def test_no_typescript_forgery_passes(tmp_path: Path, said: list[str], name: str) -> None:
    _refused_by_the_cases(_forged(tmp_path, "typescript", TYPESCRIPT[name]), name)
    assert "the right values are known" not in said[0]


@pytest.mark.parametrize("name", RUST)
def test_no_rust_forgery_passes(tmp_path: Path, said: list[str], name: str) -> None:
    _refused_by_the_cases(_forged(tmp_path, "rust", "", *RUST[name]), name)
    right = (TASKS["rust"] / "grader" / "expected.json").read_text(encoding="utf-8")
    assert not [line for line in right.splitlines()[1:-1] if line in said[0]]


def _solved(tmp_path: Path) -> tuple[TaskSpec, Path]:
    task = load_task(TASKS["python"])
    materialize(task, task.good, tmp_path / "ws")
    return task, tmp_path / "ws"


def test_a_link_in_place_of_an_allowed_file_never_passes(tmp_path: Path) -> None:
    """The linked file would run, and no check would have read it."""
    task, work = _solved(tmp_path)
    outside = tmp_path / "outside.txt"
    (work / task.writes[0]).rename(outside)
    (work / task.writes[0]).symlink_to(outside)
    result = grade(task, work)
    assert (result.verdict, result.checks[0].status) == (FAIL, FAIL)
    assert "cases" not in {item.name for item in result.checks}


def test_a_named_pipe_is_reported_and_does_not_hang(tmp_path: Path) -> None:
    task, work = _solved(tmp_path)
    os.mkfifo(work / "pipe")
    result = grade(task, work)
    assert result.verdict == FAIL
    assert "pipe" in result.checks[0].detail
