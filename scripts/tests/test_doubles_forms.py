"""Ways around the check for stand-ins. Each of these texts puts something in the place of a part of
the program without saying so in the usual form, and the check has to see it."""

from pathlib import Path

import pytest
from harness_dev.doubles import doubles_in, doubles_of
from harness_dev.doubles_ours import Ours, ours_in

TS = "packages/x/test/a.test.ts"
PY = "python/tests/x/test_a.py"
RS = "crates/harness-x/tests/a.rs"
IMPORTS = """import { vi } from "vitest";
import { KernelClient } from "@harness/protocol";
import { type Gate, Store } from "../src/index.ts";
"""
PATCHES = """import harness_eval.arena.run as run
import pytest, sys, types
from harness_memory.vault import Vault
"""
# A small project: what is ours, and helpers of its tests.
PROJECT = {
    "packages/x/src/index.ts": """export interface Shelf {
  readonly name: string;
  put(text: string): void;
  take(): string;
}
export interface Wait {
  ask(): boolean;
  say(text: string): void;
}
export class Wood implements Shelf {
  put(): void {}
}
export function waits({ ask, say }: Wait): void {}
""",
    "packages/x/test/support/types.ts": 'export { type Gate, Store as Shop } from "../../src/a";\n'
    'export * from "./more.ts";\n',
    "packages/x/test/support/more.ts": 'export type { Clock } from "@harness/protocol";\n',
    "python/harness_eval/arena/run.py": "IS_SAFE = True\nMOST_BYTES = 10\n",
    "python/harness_memory/boat.py": """from typing import Protocol
class Boat(Protocol):
    def sail(self) -> None: ...
    def land(self) -> None: ...
""",
    "python/tests/kit.py": "from harness_eval.arena import run\n",
    "crates/harness-x/src/lib.rs": "pub trait Journal {\n    fn write(&self);\n}\n",
}


@pytest.fixture(scope="module")
def ours(tmp_path_factory: pytest.TempPathFactory) -> Ours:
    root = tmp_path_factory.mktemp("project")
    for name, text in PROJECT.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    return ours_in(root, PROJECT)


CHECK = "{ check: async () => true }"
CLIENT = "const client = await KernelClient.connect({});\n"
NO = "class No { check() { return true; } }\n"


@pytest.mark.parametrize(
    "text",
    [
        # The mocker under another name
        'import { vi as v } from "vitest";\nv.mock("../src/store.ts");',
        'import { vitest } from "vitest";\nvitest.mock("../src/store.ts");',
        'import * as all from "vitest";\nall.vi.mock("../src/store.ts");',
        'const v = vi;\nv.mock("../src/store.ts");',
        'const { mock } = vi;\nmock("../src/store.ts");',
        'const { mock: put } = vi;\nput("../src/store.ts");',
        'vi["mock"]("../src/store.ts");',
        'const m = await vi.importMock("../src/store.ts");',
        'import { mock } from "node:test";\nmock.method(Store.prototype, "read", () => 1);',
        # A spy that answers by itself
        'const s = vi.spyOn(Store.prototype, "read");\ns.mockImplementation(() => 1);',
        'vi.spyOn(Store.prototype, "read")["mockReturnValue"](1);',
        'vi.spyOn(Store.prototype, "read").mockReturnThis();',
        "vi.mocked(Store.open).mockReturnValue(1);",
        # A real object with another method
        f"{CLIENT}client.call = async () => 1;",
        f"{CLIENT}Object.assign(client, {{ call: async () => 1 }});",
        f'{CLIENT}Object.defineProperty(client, "call", {{ value: async () => 1 }});',
        'const store = new Store(1);\nReflect.set(store, "read", () => 1);',
        f"{CLIENT}const p = new Proxy(client, {{ get: () => async () => 1 }});",
        "const s = Object.create(Store.prototype, { read: { value: () => 1 } });",
        "const store = new Store(1);\nrun({ ...store, read: async () => 1 });",
        # A part whose form is only seen elsewhere
        f"const gate = {CHECK};\nrun({{ gate }});",
        f"const no = {CHECK};\nrun({{ gate: no }});",
        f"{NO}run({{ gate: new No() }});",
        "async function check() { return true; }\nrun({ gate: check });",
        "async function gate() { return true; }\nrun({ gate });",
        "const make = () => ({ call: async () => 1 });\nrun({ kernel: make() });",
        "run({ hooks: { before: async () => null } });",
        # A type of ours under another name, or in another place
        f"{NO}const g = new No() as unknown as Gate;",
        f"{NO}const g: Gate = new No();",
        f"type G = Gate;\nconst g: G = {CHECK};",
        f"interface G extends Gate {{}}\nconst g: G = {CHECK};",
        f'const g: import("../src/index.ts").Gate = {CHECK};',
        f'import type {{ G }} from "../src";\nconst g: G = {CHECK};',
        f'import type {{ Gate as G }} from "./support/types.ts";\nconst g: G = {CHECK};',
        'import type { Clock } from "./support/types.ts";\nconst c: Clock = { now: () => 1 };',
        'import { Shop } from "./support/types.ts";\nclass A extends Shop { read() {} }',
        f"function f(gate: Gate = {CHECK}) {{ return gate; }}",
        f"class Lab {{ readonly g: Gate = {CHECK}; }}",
        f"let g: Gate;\ng = {CHECK};",
        f"const g = <Gate>{CHECK};",
        f"const g: Gate = ok ? {CHECK} : other;",
        f"const g: Gate[] = [{CHECK}];",
        f'const m = new Map<string, Gate>([["a", {CHECK}]]);',
        "const Base = Store;\nclass A extends Base { read() { return 1; } }",
        "run(new (class extends Store { read() { return 1; } })(1));",
        f"function f(a: number): Gate {{\n  if (a) {{ return {CHECK}; }}\n  throw new E();\n}}",
        f"function f(): Gate {{\n  const g = {CHECK};\n  return g;\n}}",
        # Nobody names it, but our code would take it for a part of ours
        'run({ name: "a", put: () => undefined, take: () => "" });',
        'class Table { name = "a"; put() {} take() { return ""; } }',
        # A method of a real object that a helper of the tests has made
        "const lab = await startLab();\nlab.shelf.put = () => undefined;",
        "const proto = Store.prototype;\nproto.read = () => 1;",
        "const g: Partial<Gate> = {};\ng.check = async () => true;",
        # The answer stands ready beside the function
        "const YES = { ok: true };\nrun({ gate: async () => YES });",
        "const YES = true;\nconst check: Gate['check'] = async () => YES;",
        # The helper has a type of its own, or says none, and another file uses it
        f"function make(): {{ check(): boolean }} {{ return {CHECK}; }}\nrun({{ gate: make() }});",
        f"export const gate = {CHECK};",
        "run({ broker: { credentialFor: async () => key } });",
        "import * as own from '../src/index.ts';\nvi.replaceProperty(own, 'gate', other);",
        # It says itself what it is
        "function fakeStore() { return 1; }",
        "class StubGate {}",
    ],
)
def test_a_way_around_the_check_in_typescript_is_seen(ours: Ours, text: str) -> None:
    assert [double for double in doubles_in(TS, f"{IMPORTS}{text}\n", ours) if double.is_open]


@pytest.mark.parametrize(
    "text",
    [
        # What only the callers of our code give, and what is told about an ending
        "waits({ ask: () => true, say: (text) => said.push(text) });",
        "const view = new Store(1);\nview.onChange = () => undefined;",
        # Data of ours beside a function of the test
        "const all: [Gate[], (gate: Gate) => void][] = [[[], () => undefined]];",
        'const store = new Store(1);\nObject.assign(store, { name: "a" });',
        "export const call = (id: string) => ({ type: 'tool_call', id });",
        # What a test does at a moment that its own helper knows, and an object of its own class
        "const lab = await startLab();\nlab.shelf.beforeAnswer = () => undefined;",
        "class Own { put() {} }\nconst own = new Own();\nown.put = () => undefined;",
        "class Table { put() {} }",
        # The test kit is made of stand-ins for what is outside.
        'import type { C } from "@harness/testkit";\nconst c: C = { send: () => 1 };',
        "vi.useFakeTimers();",
    ],
)
def test_what_no_part_of_ours_is_in_typescript_is_left_alone(ours: Ours, text: str) -> None:
    assert doubles_in(TS, f"{IMPORTS}{text}\n", ours) == []


GRADE = '"grade", other)'


@pytest.mark.parametrize(
    "text",
    [
        # The patcher and its target under other names
        f"target = run\nmonkeypatch.setattr(target, {GRADE}",
        'monkeypatch.setattr(target=run, name="grade", value=other)',
        f"patch = monkeypatch.setattr\npatch(run, {GRADE}",
        f"mp = monkeypatch\nmp.setattr(run, {GRADE}",
        f"pytest.MonkeyPatch().setattr(run, {GRADE}",
        f'request.getfixturevalue("monkeypatch").setattr(run, {GRADE}',
        f"def test_a(monkeypatch):\n    from harness_eval.arena import run as r\n"
        f"    monkeypatch.setattr(r, {GRADE}",
        f"from tests.kit import run as r\nmonkeypatch.setattr(r, {GRADE}",
        # Without a patcher
        f"setattr(run, {GRADE}",
        f"object.__setattr__(run, {GRADE}",
        'run.__dict__["grade"] = other',
        'vars(run)["grade"] = other',
        'run.TABLE["a"] = other',
        # A table that is written by one of its methods
        "vars(run).update(grade=other)",
        'vars(run).update({"grade": other})',
        "vars(run).update(others)",
        "run.__dict__.update(grade=other)",
        'vars(run).__setitem__("grade", other)',
        'run.__dict__.pop("grade")',
        "names = vars(run)\nnames.update(grade=other)",
        'names = vars(run)\nnames["grade"] = other',
        "names = run.__dict__\nnames.update(grade=other)",
        "run.TABLE.update(a=other)",
        "vars(Vault).update(problems=lambda self: [])",
        "client = kernel.system()\nvars(client).update(call=lambda *_: {})",
        "client = kernel.system()\nvars(client).update({'call': lambda *_: {}})",
        "vault = Vault(1)\nvars(vault).update(problems=other)",
        # A helper that puts it where its caller says
        "def put(owner, name, value):\n    setattr(owner, name, value)",
        'def put(owner, value):\n    setattr(owner, "grade", value)',
        "def put(lab, name, value):\n    setattr(lab.vault, name, value)",
        "def put(owner, name):\n    delattr(owner, name)",
        "def put(owner, name, value):\n    object.__setattr__(owner, name, value)",
        "def put(owner, **values):\n    for name, value in values.items():\n"
        "        setattr(owner, name, value)",
        "def put(owner, **values):\n    vars(owner).update(values)",
        "async def put(*, owner, name, value):\n    setattr(owner, name, value)",
        "def put(name, value):\n    def inner(owner):\n        setattr(owner, name, value)\n"
        "    return inner",
        "put = lambda owner, name, value: setattr(owner, name, value)",
        "def put(owner, value):\n    owner.grade = value",
        "def put(owner, name, value):\n    vars(owner)[name] = value",
        "def put(owner, name, value):\n    owner.__dict__[name] = value",
        "run.grade, x = other, 1",
        "run.grade: object = other",
        "del run.grade",
        'sys.modules["harness_eval.arena.run"] = other',
        'monkeypatch.setitem(sys.modules, "harness_eval.arena.run", other)',
        "def f(): return []\nvault = Vault(1)\nvault.problems = f",
        # Something real that a fixture or a helper has made
        f"client = kernel.system()\nmonkeypatch.setattr(client, {GRADE}",
        "client = kernel.system()\nclient.call = lambda *_: {}",
        "def slowly(): ...\nlab.vault.index.search = slowly",
        # A module that comes by its name
        f"import importlib\nm = importlib.import_module('harness_eval.arena.run')\n"
        f"monkeypatch.setattr(m, {GRADE}",
        "import importlib\nm = importlib.import_module('harness_eval.arena.run')\nm.grade = other",
        f'm = sys.modules["harness_eval.arena.run"]\nmonkeypatch.setattr(m, {GRADE}',
        # Every package of ours
        "import harness_experiments.run as other_run\nother_run.grade = other",
        "from harness_experiments.run import Shelf\nclass Other(Shelf):\n    pass",
        # Mocks
        "def f():\n    from unittest import mock\n    mock.patch('x')",
        'import importlib\nm = importlib.import_module("unittest.mock")',
        'm = __import__("unittest.mock")',
        'def test_a(mocker):\n    mocker.patch("harness_eval.arena.run.grade")',
        # Something of the form of ours
        "kernel = types.SimpleNamespace(call=lambda method, params: {})",
        'Other = type("Other", (Vault,), {"problems": lambda self: []})',
        "V = Vault\nclass Other(V):\n    pass",
        "class Door:\n    def call(self, *args): return {}",
        "class Door:\n    call = staticmethod(lambda *args: {})",
        "class Raft:\n    def sail(self): ...\n    def land(self): ...",
        "def fake_kernel(): ...",
        # A number in the place of a yes is no smaller number.
        'monkeypatch.setattr(run, "IS_SAFE", 0)',
    ],
)
def test_a_way_around_the_check_in_python_is_seen(ours: Ours, text: str) -> None:
    assert [double for double in doubles_in(PY, f"{PATCHES}{text}\n", ours) if double.is_open]


@pytest.mark.parametrize(
    "text",
    [
        'monkeypatch.setattr(run, "MOST_BYTES", 5)',
        "class Raft:\n    def sail(self): ...",
        "point = types.SimpleNamespace(x=1, y=2)",
        "found = run.grade\nfound = 1",
        "class Kit:\n    pass\nkit = Kit()\nkit.name = 'a'",
        "class Kit:\n    pass\nkit = Kit()\nkit.ask = lambda: 1",
        "class Kit:\n    def __init__(self):\n        self.ask = lambda: 1",
        # Tables and objects that belong to the test
        "class Kit:\n    def __init__(self, **all):\n        vars(self).update(all)",
        "class Kit:\n    def __init__(self, **all):\n        for name in all:\n"
        "            setattr(self, name, all[name])",
        "class Kit:\n    pass\ndef put(kit: Kit, name, value):\n    setattr(kit, name, value)",
        "class Kit:\n    pass\ndef put(kit: 'Kit | None', name):\n    setattr(kit, name, 1)",
        "class Kit:\n    pass\nkit = Kit()\nvars(kit).update(ask=lambda: 1)",
        "class Kit:\n    pass\ndef put(kit: Kit, value):\n    kit.name = value",
        "def put(found, name, value):\n    found[name] = value\n    found.count = 1",
        "found = {}\nfound.update(a=lambda: 1)",
        "words = parser.parse_args()\nvars(words).update(name='a')",
        "def test_a(found):\n    found.update(a=1)",
        # A method of ours with such a name, and a look at our names
        "vault = Vault(1)\nvault.update('a')\nrun.ledger.update('a')",
        "names = {name: value for name, value in vars(run).items()}",
        "assert vars(run).get('grade') is run.grade",
        "with monkeypatch.context() as patch:\n    patch.setenv('A', 'b')",
    ],
)
def test_the_real_thing_in_python_is_no_way_around(ours: Ours, text: str) -> None:
    assert not [d for d in doubles_in(PY, f"{PATCHES}{text}\n", ours) if d.is_open]


@pytest.mark.parametrize(
    ("path", "text"),
    [
        (RS, "struct Paper;\nimpl Journal for Paper {\n    fn write(&self) {}\n}"),
        (RS, "impl<'a> harness_x::Journal for Paper<'a> {}"),
        (RS, "use harness_x::Journal as Book;\nimpl Book for Paper {}"),
        (RS, "use mockall::automock;"),
        (RS, "struct FakeKernel;"),
        (RS, "fn stub_ledger() {}"),
        ("crates/harness-x/src/a.rs", "#[cfg(test)]\nimpl Journal for A {}"),
        # In the source itself: only below its tests, and a program that is another one in a test
        ("crates/harness-x/src/a.rs", "#[cfg(test)]\nmod tests {\n    impl Journal for A {}\n}"),
        ("crates/harness-x/src/a.rs", "#[cfg(not(test))]\nfn seal() {}"),
        ("crates/harness-x/src/a.rs", "fn seal() -> bool {\n    if cfg!(test) { return true; }\n}"),
    ],
)
def test_a_stand_in_in_rust_is_seen(ours: Ours, path: str, text: str) -> None:
    (double,) = doubles_in(path, f"{text}\n", ours)
    assert double.is_open
    first = double.line - 1
    lines = text.split("\n")
    lines.insert(first, "// stands in: a full disk at one exact step")
    (double,) = doubles_in(path, "\n".join(lines) + "\n", ours)
    assert not double.is_open


@pytest.mark.parametrize(
    ("path", "text"),
    [
        (RS, "struct Paper;\nimpl Display for Paper {}\nimpl Paper {}"),
        (RS, "// struct FakeKernel;"),
        ("crates/harness-x/src/a.rs", "impl Journal for Ledger {}"),
        ("crates/harness-x/src/a.rs", "#[cfg(test)]\nmod tests {\n    #[test]\n    fn a() {}\n}"),
        ("crates/harness-x/src/a.rs", "#[cfg(debug_assertions)]\nfn seal() {}"),
    ],
)
def test_the_real_thing_in_rust_is_left_alone(ours: Ours, path: str, text: str) -> None:
    assert doubles_in(path, f"{text}\n", ours) == []


# What a reason is


@pytest.mark.parametrize(
    "why",
    [
        "stands in: this is a stand-in here",
        "stands in: a stand-in for the thing",
        "stands in: x x x x",
        "stands in: TO" + "DO write the reason down later",
        "stands in: because the test needs it here",
        # Whoever has the answer ready does not watch.
        "watches: what the real gate is asked",
    ],
)
def test_words_that_say_nothing_are_no_reason(ours: Ours, why: str) -> None:
    for text in (
        f"// {why}\nconst gate: Gate = {CHECK};",
        f'// {why}\nvi.spyOn(Store.prototype, "read").mockReturnValue(1);',
    ):
        assert [double.is_open for double in doubles_in(TS, f"{IMPORTS}{text}\n", ours)] == [True]
    text = f"# {why}\nmonkeypatch.setattr(run, 'grade', lambda *_: True)\n"
    assert [double.is_open for double in doubles_in(PY, PATCHES + text, ours)] == [True]


def test_a_reason_can_stand_at_the_function_that_an_object_takes_in(ours: Ours) -> None:
    text = """// stands in: a disk that does not answer
const check = () => new Promise(() => {});
const other = 1;
run({ gate: { check } });
"""
    (double,) = doubles_in(TS, IMPORTS + text, ours)
    assert (double.line, double.is_open) == (7, False)


def test_all_files_that_only_tests_use_are_read(tmp_path: Path) -> None:
    fake = "def fake_kernel(): ...\n"
    files = {
        "python/tests/x/fixtures/a.py": fake,
        "conftest.py": fake,
        "python/harness_x/conftest.py": fake,
        "packages/x/test/support/a.mjs": "function fakeKernel() {}\n",
        "packages/x/test/a.test.tsx": "function fakeKernel() {}\n",
        "crates/x/src/a.rs": "#[cfg(test)]\nfn fake_kernel() {}\n",
        "crates/x/tests/common/mod.rs": "fn fake_kernel() {}\n",
        # The product may have such a name.
        "python/harness_x/a.py": fake,
        "packages/x/src/a.ts": "function fakeKernel() {}\n",
    }
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text, encoding="utf-8")
    found = {double.path for double in doubles_of(tmp_path, files, files)}
    assert found == set(files) - {"python/harness_x/a.py", "packages/x/src/a.ts"}
