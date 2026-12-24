"""The check for stand-ins: the usual forms, what it leaves alone, what counts as a reason, and the
program itself. `test_doubles_forms.py` has the ways around it."""

import subprocess
import sys
from pathlib import Path

import pytest
from harness_dev import doubles
from harness_dev.doubles import LIMIT, OURS, OUTSIDE, doubles_in, split_later

REPO = Path(__file__).resolve().parents[2]
TS = "packages/x/test/a.test.ts"
PY = "python/tests/x/test_a.py"
IMPORTS = """import { vi } from "vitest";
import { KernelClient, type Clock } from "@harness/protocol";
import { type Gate, Store } from "../src/index.ts";
import type { Channel } from "@harness/testkit";
"""
PATCHES = """import harness_eval.arena.run as run
import socket
from harness_memory.vault import Vault
"""


def found(path: str, text: str) -> list[tuple[str, str]]:
    return [(double.kind, double.form) for double in doubles_in(path, text)]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ('vi.mock("../src/store.ts");', (OURS, "module")),
        ('vi.doMock("@harness/protocol", () => ({}));', (OURS, "module")),
        ('vi.mock("node:fs");', (OUTSIDE, "module")),
        ('vi.stubGlobal("fetch", async () => null);', (OUTSIDE, "stubGlobal")),
        ("const f = vi.fn();", (OUTSIDE, "fn")),
        ('vi.spyOn(Store.prototype, "read").mockResolvedValue(1);', (OURS, "method")),
        ('vi.spyOn(Date, "now").mockReturnValueOnce(1);', (OUTSIDE, "method")),
        ("class A implements Gate { check() { return true; } }", (OURS, "implements")),
        ("class A extends Store { read() { return 1; } }", (OURS, "extends")),
        ("const gate: Gate = { check: async () => true };", (OURS, "object")),
        ("const c = { call } as unknown as KernelClient;", (OURS, "object")),
        ("const c = { call: async () => 1 };\nrun(c as never as KernelClient);", (OURS, "object")),
        ("const make = (): Gate => ({ check: async () => true });", (OURS, "object")),
        ("function make(): Gate {\n  return { check: () => true };\n}", (OURS, "object")),
        ("run({ gate: { check: async () => true } });", (OURS, "part")),
        ("run({ kernel: async () => ({ ok: true }) });", (OURS, "part")),
        ("run({ call: async (method: string) => ({ method }) });", (OURS, "part")),
        ("class Door { async call(method: string) { return method; } }", (OURS, "class")),
        ("Store.prototype.read = () => 1;", (OURS, "written over")),
        ("globalThis.fetch = async () => null;", (OUTSIDE, "written over")),
    ],
)
def test_a_stand_in_in_typescript_is_found(text: str, expected: tuple[str, str]) -> None:
    assert expected in found(TS, IMPORTS + text + "\n")


@pytest.mark.parametrize(
    "text",
    [
        "const client = await KernelClient.connect({ appHome, as: 'owner' });",
        "const store = new Store(folder);",
        "const spy = vi.spyOn(Store.prototype, 'read');",
        # Data is no part of the program, and a function that hands over the real thing neither.
        "const limits: Gate = { most: 3, names: ['α'] };",
        "run({ owner: async () => owner, system: () => at.system });",
        "class Late extends StoreError {}",
        "const channel: Channel = { send: async () => undefined };",
        "// vi.mock('../src/store.ts') is what we do not do",
        "const text = \"vi.mock('../src/store.ts')\";",
    ],
)
def test_the_real_thing_in_typescript_is_left_alone(text: str) -> None:
    assert found(TS, IMPORTS + text + "\n") == []


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ('monkeypatch.setattr(run, "grade", lambda *_: True)', (OURS, "setattr")),
        ('monkeypatch.setattr("harness_eval.arena.run.grade", other)', (OURS, "setattr")),
        ('monkeypatch.setattr(Vault, "problems", other)', (OURS, "setattr")),
        ('monkeypatch.setitem(run.TABLE, "a", other)', (OURS, "setitem")),
        ('monkeypatch.delattr(run, "grade")', (OURS, "delattr")),
        ('monkeypatch.setattr(socket, "socket", other)', (OUTSIDE, "setattr")),
        ("run.grade = other", (OURS, "assignment")),
        ("from unittest.mock import patch", (OURS, "mock")),
        ("import unittest.mock", (OURS, "mock")),
        ("class Broken(Vault):\n    pass", (OURS, "class")),
        ("class FakeKernel:\n    pass", (OURS, "class")),
        ("class Door:\n    def call(self, method, params): ...", (OURS, "class")),
        ('monkeypatch.setattr(run, "PATIENCE_S", 0.5)', (LIMIT, "setattr")),
        ('monkeypatch.setattr(run, "MOST_BYTES", 4 * 1024)', (LIMIT, "setattr")),
    ],
)
def test_a_stand_in_in_python_is_found(text: str, expected: tuple[str, str]) -> None:
    assert found(PY, f"{PATCHES}{text}\n") == [expected]


def test_another_name_of_the_patcher_hides_nothing() -> None:
    held = "with pytest.MonkeyPatch.context() as patch:\n    patch.setattr(run, 'grade', other)\n"
    named = "def test_a(mp: pytest.MonkeyPatch) -> None:\n    mp.setattr(run, 'grade', other)\n"
    for text in (held, named):
        assert found(PY, PATCHES + text) == [(OURS, "setattr")]


@pytest.mark.parametrize(
    "text",
    [
        'monkeypatch.setenv("PATH", "/bin")',
        "monkeypatch.chdir(tmp_path)",
        "vault = Vault(home)",
        "class Refused(run.ArenaError):\n    pass",
        "text = \"monkeypatch.setattr(run, 'grade', other)\"",
        "TABLE = {'a': 1}\nmonkeypatch.setitem(TABLE, 'a', 2)",
    ],
)
def test_the_real_thing_in_python_is_left_alone(text: str) -> None:
    assert found(PY, f"{PATCHES}{text}\n") == []


# What a reason is


GATE = "const gate: Gate = { check: async () => true };"


@pytest.mark.parametrize(
    ("text", "is_open"),
    [
        (GATE, True),
        (f"// stands in: the word of a person at the desk\n{GATE}", False),
        (f"/** stands in: the word of a person at the desk */\n{GATE}", False),
        (f"/**\n * stands in: the word of a person\n * at the desk.\n */\n{GATE}", False),
        (f"{GATE} // stands in: the word of a person at the desk", False),
        # A reason is a sentence and stands beside the thing.
        (f"// stands in: x\n{GATE}", True),
        (f"// a stand-in for the word of a person\n{GATE}", True),
        (f"// stands in: the word of a person at the desk\n\n{GATE}", True),
        (f"// stands in: the word of a person at the desk\nconst a = 1;\n{GATE}", True),
        (f'const s = "stands in: the word of a person";\n{GATE}', True),
    ],
)
def test_only_a_sentence_beside_it_is_a_reason(text: str, is_open: bool) -> None:
    (double,) = doubles_in(TS, f"{IMPORTS}{text}\n")
    assert double.is_open is is_open


def test_one_reason_holds_for_lines_that_follow_each_other() -> None:
    patch = 'monkeypatch.setattr(run, "{}", other)\n'
    why = "# stands in: a disk that is full, which a test cannot make\n"
    first, second, third = doubles_in(
        PY, PATCHES + why + patch.format("a") + patch.format("b") + "x = 1\n" + patch.format("c")
    )
    assert [first.is_open, second.is_open, third.is_open] == [False, False, True]


@pytest.mark.parametrize(
    "text",
    [
        "function make(): Gate {\n  const a = 1;\n  return { check: () => a === 1 };\n}",
        "const make = (\n  a: number,\n): Gate => ({\n  check: () => a === 1,\n});",
        "const made = { check: () => true };\nconst b = 1;\nrun(made as unknown as Gate);",
    ],
)
def test_a_reason_can_stand_where_the_function_or_the_object_begins(text: str) -> None:
    (double,) = doubles_in(TS, f"{IMPORTS}{text}\n")
    assert double.is_open
    (double,) = doubles_in(TS, f"{IMPORTS}// stands in: the word of a person here\n{text}\n")
    assert not double.is_open


def test_somebody_who_only_watches_is_counted_apart() -> None:
    gate = "const gate: Gate = { check: async (...given) => real.check(...given) };"
    text = f"{IMPORTS}// watches: what the real gate is asked\n{gate}\n"
    (double,) = doubles_in(TS, text)
    assert (double.is_open, double.only_watches) == (False, True)
    (double,) = doubles_in(TS, text.replace("watches", "stands in"))
    assert (double.is_open, double.only_watches) == (False, False)


def test_a_smaller_number_needs_no_reason() -> None:
    (double,) = doubles_in(PY, f"{PATCHES}monkeypatch.setattr(run, 'WAIT_S', 1)\n")
    assert not double.is_open


# Which files are read, and what is made real later


def test_only_the_files_of_tests_are_read() -> None:
    names = [
        *(TS, PY, "scripts/tests/test_a.py", "apps/web/e2e/a.spec.ts"),
        *("packages/x/test/support/lab.ts", "packages/x/test/ui/a.test.tsx"),
        *("packages/x/test/fixtures/a.ts", "python/tests/x/fixtures/a.py", "conftest.py"),
        *("packages/x/test/support/a.mjs", "crates/x/tests/a.rs", "crates/x/src/a.rs"),
    ]
    others = [
        *("packages/x/src/a.ts", "python/harness_eval/a.py", "scripts/check.sh"),
        *("packages/x/test/fixtures/a.json", "crates/x/build.rs", "README.md"),
    ]
    assert doubles.test_files([*names, *others]) == names


def test_a_debt_is_no_mistake_and_a_line_that_nothing_needs_is_one() -> None:
    open_one = doubles_in(TS, f"{IMPORTS}{GATE}\n")
    explained = doubles_in(TS, f"{IMPORTS}// stands in: the word of a person\n{GATE}\n")
    assert split_later(open_one, {}) == (open_one, [], [])
    assert split_later(open_one, {"packages/x/": "later"}) == ([], open_one, [])
    assert split_later(explained, {"packages/x/": "later"}) == ([], [], ["packages/x/"])
    assert split_later(open_one, {"packages/y/": "later"}) == (open_one, [], ["packages/y/"])


# The program


def find(root: Path, *words: str) -> "subprocess.CompletedProcess[str]":
    command = [sys.executable, str(root / "scripts/find_doubles.py"), "--root", str(root), *words]
    return subprocess.run(command, capture_output=True, text=True, check=False)


@pytest.fixture
def project(sandbox_repo: Path) -> Path:
    """The scripts in a repository that has no tests and no debts."""
    subprocess.run(["git", "-C", str(sandbox_repo), "rm", "-rq", "scripts/tests"], check=True)
    rules = sandbox_repo / "scripts/harness_dev/doubles.py"
    before, _, rest = rules.read_text(encoding="utf-8").partition("LATER: dict[str, str] = {\n")
    after = rest.partition("}\n")[2]
    rules.write_text(f"{before}LATER: dict[str, str] = {{}}\n{after}", encoding="utf-8")
    return sandbox_repo


def plant(root: Path, name: str, text: str) -> None:
    (root / name).parent.mkdir(parents=True, exist_ok=True)
    (root / name).write_text(text, encoding="utf-8")


def test_the_program_names_the_place_and_ends_with_one(project: Path) -> None:
    assert find(project).returncode == 0
    plant(project, TS, f"{IMPORTS}{GATE}\n")
    plant(project, PY, f"{PATCHES}monkeypatch.setattr(run, 'grade', other)\n")
    done = find(project)
    assert done.returncode == 1
    assert f"{TS}:5: ours: object: gate for Gate" in done.stdout
    assert f"{PY}:4: ours: setattr: harness_eval.arena.run.grade" in done.stdout
    assert "2 of 2 without a reason" in done.stderr
    plant(project, PY, "x = 1\n")
    plant(project, TS, f"{IMPORTS}// stands in: the word of a person at the desk\n{GATE}\n")
    done = find(project, "--list")
    assert (done.returncode, "| packages/x | 1 |" in done.stdout) == (0, True)


def test_what_cannot_be_read_is_never_a_pass(project: Path) -> None:
    for name, text in ((TS, "const = ;\n"), (PY, "def broken(:\n")):
        plant(project, name, text)
        done = find(project)
        assert (done.returncode, "could not run" in done.stderr) == (2, True)
        (project / name).unlink()
    assert find(project, "packages/nothing").returncode == 2


def test_no_test_of_this_repository_has_a_stand_in_without_a_reason() -> None:
    done = find(REPO)
    assert done.returncode == 0, done.stdout + done.stderr
