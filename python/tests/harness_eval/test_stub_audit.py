"""Hollow code is found in all three languages; honest code passes."""

import pytest
from harness_eval.stub_audit import audit_source
from harness_eval.stub_audit.__main__ import main

# Markers are put together here so that the audit does not report this test file.
UNFINISHED = "TO" + "DO"

HOLLOW = {
    "py-marker": ("a.py", f"x = 1  # {UNFINISHED} later\n", "marker"),
    "py-pass": ("a.py", "def f(a):\n    pass\n", "empty-body"),
    "py-docstring-only": ("a.py", 'def f(a):\n    """Does it."""\n', "empty-body"),
    "py-ellipsis": ("a.py", "def f(a):\n    ...\n", "empty-body"),
    "py-fixed-value": ("a.py", "def f(a):\n    return None\n", "placeholder-return"),
    "py-raise": ("a.py", "def f(a):\n    raise NotImplementedError\n", "missing-code"),
    "py-except": ("a.py", "try:\n    f()\nexcept Exception:\n    pass\n", "silent-error"),
    "py-suppress": ("a.py", "with suppress(Exception):\n    f()\n", "silent-error"),
    "py-syntax": ("a.py", "def f(:\n", "syntax"),
    "ts-empty": ("a.ts", "export function f(a: string): void {}\n", "empty-body"),
    "ts-fixed-value": (
        "a.ts",
        "function f(a: string) { return null; }\n",
        "placeholder-return",
    ),
    "ts-method": ("a.ts", "class A { run(x: number) { return []; } }\n", "placeholder-return"),
    "ts-catch": ("a.ts", "try { f(); } catch {}\n", "silent-error"),
    "ts-catch-error": ("a.ts", "try { f(); } catch (e) { /* ignore */ }\n", "silent-error"),
    "ts-promise": ("a.ts", "f().catch(() => {});\n", "silent-error"),
    "ts-words": ("a.ts", 'throw new Error("not ' + 'implemented");\n', "marker"),
    "tsx-empty": ("a.tsx", "const A = () => <b onClick={() => {}}>x</b>;\n", "empty-body"),
    "rs-todo": ("a.rs", "fn f() -> u8 { todo!() }\n", "missing-code"),
    "rs-unimplemented": ("a.rs", "fn f() -> u8 { unimplemented!() }\n", "missing-code"),
    "rs-empty": ("a.rs", "pub fn f(a: u8) {}\n", "empty-body"),
    "rs-fixed-value": ("a.rs", "pub fn f(a: u8) -> Option<u8> { None }\n", "placeholder-return"),
    "rs-ok": ("a.rs", "pub fn f(a: u8) -> Result<(), E> { Ok(()) }\n", "placeholder-return"),
    "rs-arm": ("a.rs", "fn f() { match g() { Ok(v) => h(v), Err(_) => {} } }\n", "silent-error"),
    "rs-if-let": ("a.rs", "fn f() { if let Err(_e) = g() {} }\n", "silent-error"),
    "rs-ignored": ("a.rs", "#[test]\n#[ignore]\nfn t() { assert!(f()); }\n", "skipped-test"),
    "ts-skip": ("test/a.test.ts", 'it.skip("x", () => { f(); });\n', "skipped-test"),
    "ts-only": ("test/a.test.ts", 'describe.only("x", () => { f(); });\n', "skipped-test"),
    "py-skip": ("tests/test_a.py", "@pytest.mark.skip\ndef test_a():\n    f()\n", "skipped-test"),
}

HONEST = {
    "py-code": ("a.py", "def f(a):\n    return a + 1\n"),
    "py-constant": ("a.py", "def version():\n    return None\n"),
    "py-protocol": ("a.py", "class P(Protocol):\n    def f(self, a): ...\n"),
    "py-abstract": ("a.py", "class P:\n    @abstractmethod\n    def f(self, a): ...\n"),
    "py-named-error": ("a.py", "try:\n    f()\nexcept OSError as e:\n    log(e)\n"),
    "ts-code": ("a.ts", "export function f(a: number) { return a + 1; }\n"),
    "ts-reason": ("a.ts", "function f() { /* intentionally empty: the base class cleans up */ }\n"),
    "ts-constructor": ("a.ts", "class A { constructor(private readonly x: number) {} }\n"),
    "ts-catch": ("a.ts", "try { f(); } catch (e) { report(e); }\n"),
    "ts-unused": ("a.ts", "const f = (_a: string) => { return null; };\n"),
    "rs-code": ("a.rs", "pub fn f(a: u8) -> Option<u8> { a.checked_add(1) }\n"),
    "rs-arm": ("a.rs", "fn f() { match g() { Ok(v) => h(v), Err(_) => stop() } }\n"),
    "rs-trait": ("a.rs", "trait T { fn f(&self, a: u8); }\n"),
    "greek": ("a.py", 'def f(όνομα):\n    return f"Γεια σου {όνομα}"\n'),
    "other-language": ("a.txt", UNFINISHED),
}


@pytest.mark.parametrize("name", sorted(HOLLOW))
def test_hollow_code_is_found(name: str) -> None:
    path, source, rule = HOLLOW[name]
    assert rule in {item.rule for item in audit_source(path, source)}


@pytest.mark.parametrize("name", sorted(HONEST))
def test_honest_code_passes(name: str) -> None:
    path, source = HONEST[name]
    assert audit_source(path, source) == []


def test_finding_names_the_line() -> None:
    found = audit_source("a.py", "x = 1\n\n\ndef f(a):\n    pass\n")
    assert [(item.line, item.rule) for item in found] == [(4, "empty-body")]


def test_exclusion_without_reason_is_refused(tmp_path) -> None:  # type: ignore[no-untyped-def]
    policy = tmp_path / "policy.toml"
    policy.write_text('[[exclude]]\npath = "**"\n', encoding="utf-8")
    assert main(["--root", str(tmp_path), "--policy", str(policy), "a.py"]) == 2
