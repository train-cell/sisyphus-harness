"""Hollow code is found in all three languages; honest code passes."""

import subprocess
from fnmatch import fnmatch
from pathlib import Path

import pytest
from harness_eval.stub_audit import audit_source
from harness_eval.stub_audit.__main__ import load_exclusions, main
from harness_eval.stub_audit.tree import MAX_DEPTH
from tests.harness_eval.hard_texts import HARD, within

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
    # Linters force the underscore on an unused name, so it is no sign of an honest function.
    "py-underscore": ("a.py", "def valid(_a, _b):\n    return True\n", "placeholder-return"),
    "ts-underscore": (
        "a.ts",
        "function valid(_a: string, _b: string) { return true; }\n",
        "placeholder-return",
    ),
    "rs-underscore": (
        "a.rs",
        "fn valid(_a: &str, _b: &str) -> bool { true }\n",
        "placeholder-return",
    ),
    "py-lower-marker": ("a.py", f"x = 1  # {UNFINISHED.lower()}: later\n", "marker"),
    "py-blank-call": ("a.py", "def f(a):\n    return set()\n", "placeholder-return"),
    "py-blank-pair": ("a.py", "def f(a):\n    return [], None\n", "placeholder-return"),
    "py-deleted-input": ("a.py", "def f(a):\n    del a\n    return None\n", "placeholder-return"),
    "py-star": ("a.py", "def f(*args, **kw):\n    return None\n", "placeholder-return"),
    "py-except-blank": (
        "a.py",
        "def g():\n    try:\n        return f()\n    except Exception:\n        return None\n",
        "silent-error",
    ),
    "py-except-tuple": (
        "a.py",
        "try:\n    f()\nexcept (OSError, Exception):\n    x = None\n",
        "silent-error",
    ),
    "py-named-like-protocol": (
        "a.py",
        "class S(StoreProtocol):\n    def save(self, x): ...\n",
        "empty-body",
    ),
    "py-skip-call": (
        "tests/test_a.py",
        "def test_a():\n    pytest.skip('later')\n    f()\n",
        "skipped-test",
    ),
    "py-skip-module": ("tests/test_a.py", "pytestmark = pytest.mark.skip\n", "skipped-test"),
    "py-skip-class": (
        "tests/test_a.py",
        "@unittest.skip('x')\nclass T:\n    x = 1\n",
        "skipped-test",
    ),
    "py-empty-test": ("tests/test_a.py", "def test_a():\n    pass\n", "empty-body"),
    "ts-arrow": ("a.ts", "export const f = (a: string) => null;\n", "placeholder-return"),
    "ts-bare-arrow": ("a.ts", "const f = a => undefined;\n", "placeholder-return"),
    "ts-member": ("a.ts", "const c = { valid: (_a: string) => true };\n", "placeholder-return"),
    "ts-cast": ("a.ts", "function f(a: string) { return [] as string[]; }\n", "placeholder-return"),
    "ts-resolved": (
        "a.ts",
        "async function f(a: string) { return Promise.resolve(null); }\n",
        "placeholder-return",
    ),
    "ts-new-map": ("a.ts", "function f(a: string) { return new Map(); }\n", "placeholder-return"),
    "ts-void-input": (
        "a.ts",
        "function f(a: string) { void a; return null; }\n",
        "placeholder-return",
    ),
    "ts-catch-blank": (
        "a.ts",
        "function f() { try { return g(); } catch { return null; } }\n",
        "silent-error",
    ),
    "ts-catch-void": ("a.ts", "try { f(); } catch (e) { void e; }\n", "silent-error"),
    "ts-promise-blank": ("a.ts", "f().catch(() => []);\n", "silent-error"),
    "ts-promise-function": ("a.ts", "f().catch(function () {});\n", "silent-error"),
    "ts-empty-test": ("test/a.test.ts", 'it("works", () => {});\n', "empty-body"),
    "ts-test-without-body": ("test/a.test.ts", 'it("works");\n', "skipped-test"),
    "ts-skip-if": ("test/a.test.ts", 'it.skipIf(true)("x", () => { f(); });\n', "skipped-test"),
    "ts-skip-option": (
        "test/a.test.ts",
        'it("x", { skip: true }, () => { f(); });\n',
        "skipped-test",
    ),
    "js-empty": ("a.mjs", "export function f(a) {}\n", "empty-body"),
    "rs-vec": ("a.rs", "fn f(a: u8) -> Vec<u8> { vec![] }\n", "placeholder-return"),
    "rs-ok-true": ("a.rs", "fn f(a: u8) -> Result<bool, E> { Ok(true) }\n", "placeholder-return"),
    "rs-ok-none": (
        "a.rs",
        "fn f(a: u8) -> Result<Option<u8>, E> { Ok(None) }\n",
        "placeholder-return",
    ),
    "rs-return": ("a.rs", "fn f(a: u8) -> Option<u8> { return None; }\n", "placeholder-return"),
    "rs-map": ("a.rs", "fn f(a: u8) -> M { HashMap::new() }\n", "placeholder-return"),
    "rs-ignored-input": ("a.rs", "fn f(a: u8) -> bool { let _ = a; true }\n", "placeholder-return"),
    "rs-path-macro": ("a.rs", "fn f() { std::todo!() }\n", "missing-code"),
    "rs-rest-arm": (
        "a.rs",
        "fn f() { match g() { Ok(v) => h(v), Err(..) => {} } }\n",
        "silent-error",
    ),
    "rs-named-arm": (
        "a.rs",
        "fn f() { match g() { Ok(v) => h(v), Err(e) => {} } }\n",
        "silent-error",
    ),
    "rs-dropped-result": ("a.rs", "fn f() { let _ = std::fs::remove_file(p); }\n", "silent-error"),
    "rs-dropped-ok": ("a.rs", "fn f() { g().ok(); }\n", "silent-error"),
    "rs-empty-test": ("tests/a.rs", "#[test]\nfn t() {}\n", "empty-body"),
}

HONEST = {
    "py-code": ("a.py", "def f(a):\n    return a + 1\n"),
    "py-constant": ("a.py", "def version():\n    return None\n"),
    "py-protocol": ("a.py", "class P(Protocol):\n    def f(self, a): ...\n"),
    "py-abstract": ("a.py", "class P:\n    @abstractmethod\n    def f(self, a): ...\n"),
    "py-exit": ("a.py", "class A:\n    def __exit__(self, t, v, b):\n        return False\n"),
    "py-abstract-raise": (
        "a.py",
        "class P:\n    @abstractmethod\n    def f(self, a):\n        raise NotImplementedError\n",
    ),
    "py-reasoned": ("a.py", "def f(a):\n    pass  # intentionally empty: the base class logs\n"),
    "py-reasoned-error": (
        "a.py",
        "try:\n    f()\nexcept KeyError:\n    # intentionally ignored: optional name\n    pass\n",
    ),
    "py-type-checking": ("a.py", "if TYPE_CHECKING:\n    def f(a: int) -> int: ...\n"),
    "py-parse": (
        "a.py",
        "def f(a):\n    try:\n        return int(a)\n    except ValueError:\n        return None\n",
    ),
    "py-broad-reported": ("a.py", "try:\n    f()\nexcept Exception as e:\n    log(e)\n"),
    "py-fake": (
        "tests/test_a.py",
        "class Fake:\n    def close(self): ...\n    def f(self, a): return None\n",
    ),
    "py-conditional-skip": (
        "tests/test_a.py",
        "def test_a():\n    if not linux:\n        pytest.skip('Linux only')\n    assert f()\n",
    ),
    "py-skipif": (
        "tests/test_a.py",
        "@pytest.mark.skipif(mac, reason='x')\ndef test_a():\n    f()\n",
    ),
    "py-named-error": ("a.py", "try:\n    f()\nexcept OSError as e:\n    log(e)\n"),
    "ts-code": ("a.ts", "export function f(a: number) { return a + 1; }\n"),
    "ts-reason": ("a.ts", "function f() { /* intentionally empty: the base class cleans up */ }\n"),
    "ts-constructor": ("a.ts", "class A { constructor(private readonly x: number) {} }\n"),
    "ts-catch": ("a.ts", "try { f(); } catch (e) { report(e); }\n"),
    "ts-callback": ("a.ts", 'list.addEventListener("x", (event) => { return false; });\n'),
    "ts-filter": ("a.ts", "const all = list.filter((_item) => true);\n"),
    "ts-private-constructor": ("a.ts", "class A { private constructor() {} }\n"),
    "ts-export-all-types": ("a.ts", 'export type * from "./a.ts";\n'),
    "ts-reasoned-value": (
        "a.ts",
        "function f(_a: string) {\n  // intentionally fixed: this backend never streams\n"
        "  return false;\n}\n",
    ),
    "ts-reasoned-catch": (
        "a.ts",
        "function f() { try { g(); } catch { return null; /* intentionally ignored: x */ } }\n",
    ),
    "ts-fake": ("test/a.test.ts", "const fake = { send: (_a: string) => null, stop() {} };\n"),
    "ts-each": ("test/a.test.ts", 'it.each([1])("x %s", (n) => { expect(n).toBe(1); });\n'),
    "rs-code": ("a.rs", "pub fn f(a: u8) -> Option<u8> { a.checked_add(1) }\n"),
    "rs-arm": ("a.rs", "fn f() { match g() { Ok(v) => h(v), Err(_) => stop() } }\n"),
    "rs-trait": ("a.rs", "trait T { fn f(&self, a: u8); }\n"),
    "rs-arm-return": (
        "a.rs",
        "fn f() -> Option<u8> { match g() { Ok(v) => Some(v), Err(_) => return None } }\n",
    ),
    "rs-guarded-arm": (
        "a.rs",
        "fn f() { match g() { Err(e) if e.kind() == NotFound => {} r => h(r) } }\n",
    ),
    "rs-write": ("a.rs", 'fn f(s: &mut String) { let _ = write!(s, "a"); }\n'),
    "rs-reasoned-drop": (
        "a.rs",
        "fn f() {\n    // intentionally ignored: nobody listens\n    let _ = tx.send(1);\n}\n",
    ),
    "rs-reasoned-value": (
        "a.rs",
        "fn f(_a: u8) -> bool {\n    false // intentionally fixed: no network here\n}\n",
    ),
    "rs-fake": (
        "a.rs",
        "#[cfg(test)]\nmod tests {\n    fn stop(_a: u8) {}\n    fn f() { let _ = g(); }\n}\n",
    ),
    "rs-safe-extern": ("a.rs", 'unsafe extern "C" {\n    pub safe fn getpid() -> i32;\n}\n'),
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


def test_a_reason_does_not_excuse_the_next_function() -> None:
    source = "fn a() {} // intentionally empty: x is done elsewhere\nfn b() {}\n"
    assert [(item.line, item.rule) for item in audit_source("a.rs", source)] == [(2, "empty-body")]


@pytest.mark.parametrize("name", HARD)
def test_no_text_of_half_a_megabyte_holds_the_audit(name: str) -> None:
    ending, make = HARD[name]
    text = make(1 << 19)
    with within(20):
        found = audit_source(f"a{ending}", text)
    assert "syntax" not in {item.rule for item in found}


@pytest.mark.parametrize(
    ("path", "opens", "closes"),
    [("a.rs", "fn a() {", "}"), ("a.ts", "function a() {", "}"), ("a.ts", "f(() => {", "})")],
)
def test_code_that_is_nested_too_deeply_is_a_finding_and_no_silence(
    path: str, opens: str, closes: str
) -> None:
    with within(20):
        found = audit_source(path, opens * 20_000 + "b();" + closes * 20_000)
    assert [(item.rule, str(MAX_DEPTH) in item.message) for item in found] == [("syntax", True)]
    assert "syntax" not in {item.rule for item in audit_source(path, opens * 50 + closes * 50)}


REASONS = {
    "above": ("// intentionally empty: x\nfn a() {}\n", True),
    "above, behind code": ("b(); // intentionally empty: x\nfn a() {}\n", False),
    "two lines above": ("// intentionally empty: x\n\nfn a() {}\n", False),
    "on the line": ("fn a() {} // intentionally empty: x\n", True),
    "below": ("fn a() {}\n// intentionally empty: x\n", False),
    "on the last line": ("fn a() {\n    // intentionally empty: x\n}\n", True),
    "without a comment": ("intentionally empty: x // y\nfn a() {}\n", False),
    "without a reason": ("// intentionally empty:\nfn a() {}\n", False),
    "with a second comment in between": (
        "/* a */ b(); // Intentionally Empty: x\nfn a() {}\n",
        True,
    ),
    "the word twice": ("// intentionally empty: intentionally fixed: x\nfn a() {}\n", True),
    "the first one is no comment": (
        "fn a() { intentionally empty: #intentionally fixed: x\n}",
        True,
    ),
}


@pytest.mark.parametrize("name", REASONS)
def test_where_a_reason_counts(name: str) -> None:
    source, counts = REASONS[name]
    found = {item.rule for item in audit_source("a.rs", source)}
    assert ("empty-body" not in found) is counts


ATTRIBUTES = {
    "a test module": ("#[cfg(test)]\nmod t { fn a(x: u8) {} }", False),
    "a comment between": (
        "#[cfg(test)]\n// b\n#[allow(x)]\nmod t { mod u { fn a(x: u8) {} } }",
        False,
    ),
    "the attribute of the item before": (
        "#[cfg(test)]\nfn b() { c(); }\nmod t { fn a(x: u8) {} }",
        True,
    ),
    "a test in a test module": ("#[cfg(test)]\nmod t { #[test]\n// b\nfn a() {} }", True),
    "the function after a test": (
        "#[cfg(test)]\nmod t { #[test]\nfn b() { c(); }\nfn a() {} }",
        False,
    ),
    "a module after a test module": ("#[cfg(test)]\nmod t {}\nmod u { fn a(x: u8) {} }", True),
    "a block comment ends it": ("#[cfg(test)]\n/* b */\nmod t { fn a(x: u8) {} }", True),
    "a function is no module": ("#[cfg(test)]\nfn b() { fn a(x: u8) {} }", True),
}


@pytest.mark.parametrize("name", ATTRIBUTES)
def test_an_attribute_belongs_to_the_next_item_only(name: str) -> None:
    source, is_judged = ATTRIBUTES[name]
    found = [item for item in audit_source("a.rs", source) if "fn a " in item.message]
    assert bool(found) is is_judged


def test_finding_names_the_line() -> None:
    found = audit_source("a.py", "x = 1\n\n\ndef f(a):\n    pass\n")
    assert [(item.line, item.rule) for item in found] == [(4, "empty-body")]


@pytest.mark.parametrize(
    ("path", "excluded"),
    [
        ("vendor/pi/a.ts", True),
        ("python/tests/x/fixtures/bad.py", True),
        ("packages/x/test/fixtures/bad.ts", True),
        ("evals/dev/tasks/a/x.py", True),
        ("python/harness_memory/fixtures/a.py", False),
        ("packages/x/src/fixtures/a.ts", False),
    ],
)
def test_only_test_material_is_left_out(path: str, excluded: bool) -> None:
    patterns = load_exclusions(Path(__file__).parents[3] / "policy" / "stub-audit.toml")
    assert any(fnmatch(path, pattern) for pattern in patterns) is excluded


def test_an_empty_file_list_is_not_a_pass(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    policy = tmp_path / "policy.toml"
    policy.write_text("version = 1\n", encoding="utf-8")
    assert main(["--root", str(tmp_path), "--policy", str(policy)]) == 2


def test_exclusion_without_reason_is_refused(tmp_path: Path) -> None:
    policy = tmp_path / "policy.toml"
    policy.write_text('[[exclude]]\npath = "**"\n', encoding="utf-8")
    assert main(["--root", str(tmp_path), "--policy", str(policy), "a.py"]) == 2
