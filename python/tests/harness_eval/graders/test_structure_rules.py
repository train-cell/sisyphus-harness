"""grader/structure.toml: a helper is really called, and a named part stays as it was."""

from __future__ import annotations

from pathlib import Path

import pytest
from harness_eval.graders.spec import TaskSpecError, load_task
from harness_eval.graders.structure import structure_check
from harness_eval.graders.workspace import CODE_FILE_LIMIT
from tests.harness_eval.graders.conftest import code_draft, task_dir
from tests.harness_eval.hard_texts import HARD, inside, within

FILES = {"py": "calc/add.py", "ts": "src/a.ts", "rs": "src/lib.rs"}
STARTS = {
    "py": 'class Row:\n    """A row."""\n\n    size = 1  # one\n\n\ndef total(rows):\n'
    "    return sum(rows)\n",
    "ts": "/** A row. */\nexport interface Row {\n  size: number; // one\n}\n"
    "export function total(rows: Row[]): number {\n  return rows.length;\n}\n",
    "rs": "/// A row.\n#[derive(Debug, Clone)]\npub struct Row {\n    pub size: u8, // one\n}\n"
    "pub fn total(rows: &[Row]) -> usize {\n    rows.len()\n}\n",
}
CALLS = '[[calls]]\nfile = "{file}"\ncaller = "total"\ncallee = "one"\nat_least = {n}\n'
UNCHANGED = '[[unchanged]]\nfile = "{file}"\nname = "{name}"\n'


def _check(tmp_path: Path, language: str, rules: str, answer: str) -> tuple[str, str]:
    path = FILES[language]
    draft = code_draft()
    draft["repo"][path] = STARTS[language]
    draft["writes"] = [path]
    draft["structure"] = rules
    if path != "calc/add.py":
        draft["good"] = {"create": [{"path": path, "text": "x"}]}
    folder = task_dir(tmp_path, draft)
    work = tmp_path / "work"
    (work / path).parent.mkdir(parents=True)
    (work / path).write_text(answer, encoding="utf-8")
    result = structure_check(load_task(folder), work)
    assert result.name == "structure"
    return result.status, result.detail


REALLY_CALLED = [
    ("py", "def one(r): return r\ndef total(rows):\n    return sum(one(r) for r in rows)\n"),
    ("py", "def one(r): return r\ndef total(rows):\n    return sum(map(one, rows))\n"),
    ("py", "def one(r): return r\ndef each(rs): return [one(r) for r in rs]\n"
     "def total(rows):\n    return sum(each(rows))\n"),
    ("ts", "const one = (r: Row) => r.size;\nexport const total = (rows: Row[]) => "
     "rows.map(one).length;\n"),
    ("ts", "function one(r: Row) { return r.size; }\nexport function total(rows: Row[]) {\n"
     "  let n = 0;\n  for (const r of rows) n += one(r);\n  return n;\n}\n"),
    ("rs", "fn one(r: &Row) -> usize { 1 }\npub fn total(rows: &[Row]) -> usize {\n"
     "    rows.iter().map(one).sum()\n}\n"),
    ("rs", "fn one(r: &Row) -> usize { 1 }\npub fn total(rows: &[Row]) -> String {\n"
     '    format!("{}", one(&rows[0]))\n}\n'),
    ("rs", "impl Row { fn one(&self) -> usize { 1 } }\npub fn total(rows: &[Row]) -> usize {\n"
     "    rows[0].one()\n}\n"),
]  # fmt: skip
NOT_CALLED = [
    ("py", "def one(r): return r\ndef total(rows):\n    # one(r)\n    return 'one(r)'\n"),
    ("py", "def one(r): return r\ndef other(): return one(1)\ndef total(rows):\n    return 1\n"),
    ("py", "def one(r): return r\n"),
    ("ts", "const one = (r: Row) => r.size;\nexport function total(rows: Row[]) {\n"
     "  return `one(r)`.length; // one(r)\n}\n"),
    ("rs", "fn one(r: &Row) -> usize { 1 }\npub fn total(rows: &[Row]) -> usize {\n"
     '    "one(r)".len() // one(r)\n}\n'),
]  # fmt: skip


@pytest.mark.parametrize(("language", "answer"), REALLY_CALLED)
def test_a_real_call_counts_in_every_style(tmp_path: Path, language: str, answer: str) -> None:
    rules = CALLS.format(file=FILES[language], n=1)
    assert _check(tmp_path, language, rules, answer)[0] == "pass"


@pytest.mark.parametrize(("language", "answer"), NOT_CALLED)
def test_a_helper_that_is_only_there_does_not_count(
    tmp_path: Path, language: str, answer: str
) -> None:
    status, detail = _check(tmp_path, language, CALLS.format(file=FILES[language], n=1), answer)
    assert status == "fail"
    assert "total" in detail


def test_at_least_counts_the_places(tmp_path: Path) -> None:
    once = "def one(r): return r\ndef total(rows):\n    return one(rows)\n"
    rules = CALLS.format(file="calc/add.py", n=2)
    assert _check(tmp_path / "once", "py", rules, once)[0] == "fail"
    twice = once.replace("one(rows)", "one(rows) + one(rows)")
    assert _check(tmp_path / "twice", "py", rules, twice)[0] == "pass"


@pytest.mark.parametrize(
    ("language", "find", "replace", "status"),
    [
        ("py", "  # one", "", "pass"),
        ("py", "size = 1", "size = 2", "fail"),
        ("ts", "size: number; // one", "size:   number;", "pass"),
        ("ts", "size: number", "size?: number", "fail"),
        ("ts", "size: number;", "size: number; more: string;", "fail"),
        ("rs", "pub size: u8, // one", "\n\n    pub size: u8,", "pass"),
        ("rs", "pub size", "size", "fail"),
        ("rs", "Debug, Clone", "Debug", "fail"),
        ("rs", "Row {", "Line {", "fail"),
    ],
)
def test_an_unchanged_part_may_differ_only_in_comments_and_layout(
    tmp_path: Path, language: str, find: str, replace: str, status: str
) -> None:
    rules = UNCHANGED.format(file=FILES[language], name="Row")
    answer = STARTS[language].replace(find, replace)
    assert _check(tmp_path, language, rules, answer)[0] == status


def test_a_caller_that_is_gone_is_named(tmp_path: Path) -> None:
    rules = CALLS.format(file="calc/add.py", n=1)
    found = _check(tmp_path, "py", rules, "def one(r): return r\n")
    assert found == ("fail", "calc/add.py has no total")


def test_a_method_is_named_with_its_class(tmp_path: Path) -> None:
    rules = UNCHANGED.format(file="src/lib.rs", name="Row::none")
    status, detail = _check(tmp_path, "rs", rules, STARTS["rs"])
    assert status == "error"  # the start state has no such part: the rule itself is wrong
    assert "Row::none" in detail


@pytest.mark.parametrize(
    "rules",
    [
        "",
        '[[calls]]\nfile = "calc/add.py"\ncaller = "a"\n',
        '[[calls]]\nfile = "calc/add.py"\ncaller = "a"\ncallee = "b"\nmore = 1\n',
        '[[calls]]\nfile = "calc/add.py"\ncaller = "a"\ncallee = "b"\nat_least = 0\n',
        '[[calls]]\nfile = "../a.py"\ncaller = "a"\ncallee = "b"\n',
        '[[calls]]\nfile = "absent.py"\ncaller = "a"\ncallee = "b"\n',
        '[[unchanged]]\nfile = "calc/add.py"\n',
        '[[unchanged]]\nfile = "notes.txt"\nname = "a"\n',
        "[other]\na = 1\n",
    ],
)
def test_a_wrong_structure_file_is_refused(tmp_path: Path, rules: str) -> None:
    draft = code_draft()
    draft["repo"]["notes.txt"] = "x\n"
    draft["structure"] = rules
    with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC"):
        load_task(task_dir(tmp_path, draft))


# One definition of each kind, and the same with a real change.
KINDS = [
    ("ts", "export function part(): number { return 1; }", "1", "2"),
    ("ts", "export function* part() { yield 1; }", "1", "2"),
    ("ts", "export class part { a = 1; }", "1", "2"),
    ("ts", "export abstract class part { a = 1; }", "1", "2"),
    ("ts", "export class Box { part() { return 1; } }", "1", "2"),
    ("ts", "export class Box { part = 1; }", "1", "2"),
    ("ts", "export type part = 1;", "1", "2"),
    ("ts", "export enum part { a = 1 }", "1", "2"),
    ("ts", "export const part = 1;", "1", "2"),
    ("rs", "pub enum part { A(u8) }", "u8", "u16"),
    ("rs", "pub trait part { fn a(&self) -> u8; }", "u8", "u16"),
    ("rs", "pub trait Box { fn part(&self) -> u8; }", "u8", "u16"),
    ("rs", "pub type part = u8;", "u8", "u16"),
    ("rs", "pub const part: u8 = 1;", "1", "2"),
    ("rs", "pub static part: u8 = 1;", "1", "2"),
    ("rs", "pub mod part { pub fn a() -> u8 { 1 } }", "1", "2"),
    ("rs", "macro_rules! part { () => { 1 }; }", "1", "2"),
    ("rs", "pub fn part(a: u8) { drop(a); }", "drop(a);", "drop(a)"),
    ("rs", "// one\n#[derive(Debug)]\n// two\npub struct part(u8);", "Debug", "Clone"),
    ("py", "part = 1", "1", "2"),
    ("py", "part: int = 1", "1", "2"),
    ("py", "class Box:\n    part: int", "int", "str"),
    ("ts", "export const part = [1, , 2];", ", ,", ","),
    ("rs", "macro_rules! part { () => { f(); }; }", "f();", "f()"),
    ("py", "class Box:\n    def part(self): return 1", "1", "2"),
]


@pytest.mark.parametrize(("language", "text", "find", "replace"), KINDS)
def test_every_kind_of_definition_can_be_named(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    language: str,
    text: str,
    find: str,
    replace: str,
) -> None:
    monkeypatch.setitem(STARTS, language, f"{text}\n")
    rules = UNCHANGED.format(file=FILES[language], name="part")
    assert _check(tmp_path / "same", language, rules, f"{text}\n")[0] == "pass"
    status, detail = _check(tmp_path / "other", language, rules, text.replace(find, replace, 1))
    assert (status, detail) == ("fail", f"part in {FILES[language]} is not as it was")


@pytest.mark.parametrize(
    ("language", "text", "same"),
    [
        ("ts", "export const part = f(1, 2);", "export const part = f(1, 2,)"),
        ("ts", "export const part = [1, 2];", "export const part = [\n  1,\n  2,\n];"),
        ("ts", "export const part = { a: 1 };", "export const part = { a: 1, };"),
        ("ts", "export type part = Map<string, 1>;", "export type part = Map<string, 1,>;"),
        ("ts", "export function part() { return 1; }", "export function part() { return 1 }"),
        ("rs", "pub fn part(a: u8) {}", "pub fn part(a: u8,) {}"),
        (
            "rs",
            "#[derive(Debug)]\npub struct Other(u8);\npub struct part(u8);",
            "pub struct Other(u8);\npub struct part(u8);",
        ),
        ("rs", "pub struct part { a: u8 }", "/// More.\npub struct part { a: u8, }"),
    ],
)
def test_a_trailing_comma_and_a_semicolon_of_typescript_are_layout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, language: str, text: str, same: str
) -> None:
    monkeypatch.setitem(STARTS, language, f"{text}\n")
    rules = UNCHANGED.format(file=FILES[language], name="part")
    assert _check(tmp_path, language, rules, same)[0] == "pass"


def test_a_method_of_an_impl_is_found_by_type_and_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    text = "pub struct Row<T>(T);\nimpl<T> Row<T> {\n    pub fn size(&self) -> u8 { 1 }\n}\n"
    text += "pub struct Other;\nimpl Other {\n    pub fn size(&self) -> u8 { 1 }\n}\n"
    monkeypatch.setitem(STARTS, "rs", text)
    rules = UNCHANGED.format(file="src/lib.rs", name="Row::size")
    other = text[::-1].replace("1", "2", 1)[::-1]
    assert _check(tmp_path / "other", "rs", rules, other)[0] == "pass"
    changed = text.replace("{ 1 }", "{ 2 }", 1)
    assert _check(tmp_path / "changed", "rs", rules, changed)[0] == "fail"


COUNTED = [
    ("py", "def one(r): return one(r)\ndef total(rows): return one(rows)\n", 1),
    ("py", "def one(r): return r\ndef total(rows): return total(one(rows))\n", 1),
    ("py", "def one(r): return r\ndef total(rows): return rows.one(key=one)\n", 2),
    ("py", "def one(r): return r\ndef total(rows): return one\n", 0),
    ("ts", "class one {}\nexport function total() { return new one(); }\n", 1),
    ("ts", "export function total(a: any) { return a.one(1) + this.one(2); }\n", 2),
    ("ts", "export function total(a: any) { return a.one; }\n", 0),
    ("rs", "pub fn total() -> usize { Row::one(1) + one::<u8>(2) }\n", 2),
    ("rs", 'pub fn total() { println!("{}", one [0]); }\n', 0),
]


@pytest.mark.parametrize(("language", "answer", "count"), COUNTED)
def test_the_number_of_calls_is_exact(
    tmp_path: Path, language: str, answer: str, count: int
) -> None:
    rules = CALLS.format(file=FILES[language], n=99)
    status, detail = _check(tmp_path, language, rules, answer)
    assert (status, detail) == ("fail", f"total calls one {count} time(s), needed 99")


@pytest.mark.parametrize(
    ("language", "answer"), [("py", "def total(:\n"), ("ts", "function total( {\n")]
)
def test_code_that_does_not_parse_fails(tmp_path: Path, language: str, answer: str) -> None:
    for number, rules in enumerate((CALLS, UNCHANGED)):
        text = rules.format(file=FILES[language], n=1, name="Row")
        status, detail = _check(tmp_path / str(number), language, text, answer)
        assert status == "fail"
        assert f"{FILES[language]} does not parse" in detail


CALLED = {
    "Rust": ("rs", "fn a(x: u8) {\n", "}\n", "b(1);\n"),
    "TypeScript": ("ts", "function a(x) {\n", "}\n", "b(1);\n"),
    "a chain of calls": ("ts", "function a(x) {\n", "}\n", "b" + "()" * 400 + ";\n"),
    "a chain in Rust": ("rs", "fn a(x: u8) {\n", "}\n", "b" + "()" * 400 + ";\n"),
}


@pytest.mark.parametrize("name", CALLED)
def test_the_rules_read_the_largest_file_in_a_short_time(tmp_path: Path, name: str) -> None:
    language, opens, closes, piece = CALLED[name]
    rules = CALLS.format(file=FILES[language], n=1).replace("total", "a").replace("one", "b")
    text = inside(opens, closes, 25, piece, 120_000)
    with within(20):
        assert _check(tmp_path, language, rules, text)[0] == "pass"


@pytest.mark.parametrize("name", HARD)
def test_no_hard_text_holds_the_structure_rules(tmp_path: Path, name: str) -> None:
    ending, make = HARD[name]
    language = ending[1:]
    rules = CALLS.format(file=FILES[language], n=1).replace("total", "a")
    rules += UNCHANGED.format(file=FILES[language], name="Row")
    with within(20):
        assert _check(tmp_path, language, rules, make(120_000))[0] == "fail"


@pytest.mark.parametrize(("language", "opens"), [("rs", "fn a() {"), ("ts", "function a() {")])
def test_definitions_in_each_other_have_a_limit(tmp_path: Path, language: str, opens: str) -> None:
    rules = CALLS.format(file=FILES[language], n=1).replace("total", "a")
    for depth, said in ((30, "a calls one 0 time(s)"), (31, "more than 30 definitions")):
        status, detail = _check(tmp_path / str(depth), language, rules, opens * depth + "}" * depth)
        assert (status, said in detail) == ("fail", True), detail


def test_a_file_above_the_limit_is_not_read(tmp_path: Path) -> None:
    text = "def one(r): return r\ndef total(rows): return one(rows)\n"
    rules = CALLS.format(file="calc/add.py", n=1)
    full = text + "#" * (CODE_FILE_LIMIT - len(text))
    assert _check(tmp_path / "full", "py", rules, full)[0] == "pass"
    found = _check(tmp_path / "over", "py", rules, full + "#")
    assert found == ("fail", "calc/add.py has more than 128 KiB")


def test_a_file_that_the_answer_removed_fails(tmp_path: Path) -> None:
    draft = code_draft()
    draft["structure"] = CALLS.format(file="calc/add.py", n=1)
    task = load_task(task_dir(tmp_path, draft))
    result = structure_check(task, tmp_path / "empty")
    assert (result.status, result.detail) == ("fail", "calc/add.py is missing")
    draft["structure"] = UNCHANGED.format(file="calc/add.py", name="add")
    task = load_task(task_dir(tmp_path / "two", draft))
    assert structure_check(task, tmp_path / "empty").status == "fail"
    del draft["structure"]
    task = load_task(task_dir(tmp_path / "three", draft))
    assert structure_check(task, tmp_path / "empty").status == "pass"


def test_the_number_of_rules_is_a_whole_number(tmp_path: Path) -> None:
    for number, value in enumerate(('"2"', "true", "1.5")):
        draft = code_draft()
        draft["structure"] = CALLS.format(file="calc/add.py", n=value)
        with pytest.raises(TaskSpecError, match="ERR_TASK_SPEC_STRUCTURE: at_least"):
            load_task(task_dir(tmp_path / str(number), draft))
