"""`harness_dev.callers`: the functions that a row of docs/trace names, or that a file of a row
exports, and that only tests call. The tree is a small one made here, with the same kinds of files
as the repository: TypeScript, Python and Rust, and their tests in folders of their own."""

from __future__ import annotations

from pathlib import Path

from harness_dev.callers import find

TRACE = (
    "# M1.1 · Test\n\n"
    "| ID | Plan | Covers | Requirement | Code | Test | Result |\n"
    "|---|---|---|---|---|---|---|\n"
    "| M1.1-R1 | H1 | | A word is read by `helper_word`, `_hidden_word` and `onlyTested` "
    "| `packages/app/src/a.ts`, `python/pkg/mod.py`, `crates/k/src/lib.rs` "
    "| `packages/app/test/a.test.ts::x` | pass |\n"
)

FILES = {
    "packages/app/src/a.ts": (
        "export function codeUsed(): number {\n  return 1;\n}\n"
        "export function onlyTested(): number {\n  return 2;\n}\n"
        "export function neverCalled(): number {\n  return 3;\n}\n"
        "export const arrowUsed = (): number => 4;\n"
    ),
    "packages/app/src/b.ts": (
        'import { codeUsed, arrowUsed } from "./a.ts";\n'
        "export const table = { codeUsed, arrowUsed };\n"
        "export const total = codeUsed() + table.arrowUsed();\n"
    ),
    "packages/app/test/a.test.ts": (
        "import { onlyTested } from \"../src/a.ts\";\nit('x', () => onlyTested());\n"
    ),
    "python/pkg/mod.py": (
        "def helper_word():\n    return 'word'\n\n\n"
        "def _hidden_word():\n    return 'hidden'\n\n\n"
        "def used_by_code():\n    return helper_word()\n"
    ),
    "python/tests/test_mod.py": (
        "from pkg.mod import _hidden_word, used_by_code\n\n\n"
        "def test_it():\n    assert used_by_code()\n    assert _hidden_word()\n"
    ),
    "crates/k/src/lib.rs": "pub fn only_rust() -> u8 {\n    1\n}\n",
    "crates/k/tests/t.rs": "#[test]\nfn it() {\n    assert_eq!(k::only_rust(), 1);\n}\n",
}


def make_tree(root: Path) -> Path:
    (root / "docs/trace").mkdir(parents=True)
    (root / "docs/trace/M1.1.md").write_text(TRACE, encoding="utf-8")
    for name, text in FILES.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    return root


def test_a_function_that_only_tests_call_is_listed_with_its_tests(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    assert found["onlyTested"].kind == "only tests"
    assert found["onlyTested"].tests == ("packages/app/test/a.test.ts",)
    assert found["onlyTested"].where == "packages/app/src/a.ts:4"


def test_a_python_function_named_in_a_row_is_judged_by_its_callers(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    # `helper_word` is named in the row and called by `used_by_code`, code of the same file:
    # it is not listed.
    assert "helper_word" not in found
    # `used_by_code` is exported by that file and only the test of the file calls it.
    assert found["used_by_code"].kind == "only tests"
    assert found["used_by_code"].tests == ("python/tests/test_mod.py",)


def test_a_private_python_function_that_a_row_names_is_judged_too(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    # `_hidden_word` is not exported, but the row names it: only the test of its file calls it.
    assert found["_hidden_word"].kind == "only tests"
    assert found["_hidden_word"].tests == ("python/tests/test_mod.py",)


def test_a_rust_function_that_only_its_tests_call_is_listed(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    assert found["only_rust"].kind == "only tests"
    assert found["only_rust"].tests == ("crates/k/tests/t.rs",)


def test_a_reference_as_a_value_counts_as_a_use_in_the_code(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    # `codeUsed` is called in b.ts and put in an object; `arrowUsed` is an arrow function that b.ts
    # calls.
    assert "codeUsed" not in found
    assert "arrowUsed" not in found


def test_a_function_that_nothing_calls_is_listed_apart(tmp_path: Path) -> None:
    found = {item.name: item for item in find(make_tree(tmp_path))}
    assert found["neverCalled"].kind == "no caller"
    assert found["neverCalled"].tests == ()
