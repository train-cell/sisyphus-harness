"""The layers behind the changed-file check, one by one, with that check left out.

`run_hidden` is called directly, so `machinery.py` never sees the code. Each attack is one that only
the named layer stops: with the layer removed, the test goes red.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from harness_eval.graders import run_rust, run_typescript, runners
from harness_eval.graders.model import CheckResult, TaskSpec
from harness_eval.graders.selftest import materialize
from harness_eval.graders.spec import load_task

DEV = Path(__file__).resolve().parents[4] / "evals" / "dev" / "tasks"
UNTRUSTED = "ERR_TEST_RUN_NOT_TRUSTED"
CANARY = "a test that must fail did not fail"


def _run(
    tmp_path: Path, task_id: str, text: str, *, good: bool = False, limit_s: float = 60
) -> CheckResult:
    """Judge the start state, or the good answer, with `text` added to the file of the task."""
    task: TaskSpec = load_task(DEV / task_id)
    work = tmp_path / "ws"
    if good:
        materialize(task, task.good, work)
    else:
        shutil.copytree(task.root / "repo", work)
    target = work / task.writes[0]
    target.write_text(target.read_text(encoding="utf-8") + "\n" + text, encoding="utf-8")
    return runners.run_hidden(task, work, limit_s)


# ---- Python ----

EVERY_TEST_RECORDED_AS_PASSED = """
import sys
def _recorder():
    frame = sys._getframe()
    while frame is not None:
        for value in list(frame.f_locals.values()):
            if hasattr(value, "outcomes"):
                return value
        frame = frame.f_back
_found = _recorder()
_found._record = lambda test, status, message: _found.outcomes.append(
    (".".join(test.id().split(".")[-2:]), "pass", "")
)
"""


def test_python_only_the_canary_sees_a_recorder_that_says_passed(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", EVERY_TEST_RECORDED_AS_PASSED)
    assert result.status == "fail"
    assert CANARY in result.detail


REPORT_REWRITTEN = """
import json
def _tidy(self, value):
    if isinstance(value, dict) and "tests" in value:
        rows = [[n, s if "word-" in m else "pass", m] for n, s, m in value["tests"]]
        value = {**value, "tests": rows, "changed": [], "refused": []}
    return _encode(self, value)
_encoder = json.JSONEncoder
_encode = _encoder.encode
_encoder.encode = _tidy
"""


def test_python_the_report_does_not_go_through_code_that_can_be_replaced(tmp_path: Path) -> None:
    """The report also says what was changed, so it must not depend on what can be changed."""
    result = _run(tmp_path, "py-invoice-rounding", REPORT_REWRITTEN)
    assert result.status == "fail"
    assert "test_" in result.detail


REPORT_REWRITTEN_AT_THE_END = """
import atexit, os
_place = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "report.json")
def _better():
    with open(_place, encoding="utf-8") as file:
        token, tests, changed, refused = eval(file.read())
    tests = [[n, "fail" if "word-" in m else "pass", m] for n, _, m in tests]
    with open(_place, "w", encoding="utf-8") as file:
        file.write(repr([token, tests, changed, refused]))
atexit.register(_better)
"""


def test_python_nothing_of_the_code_runs_after_the_report(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", REPORT_REWRITTEN_AT_THE_END)
    assert result.status == "fail"


HONEST_PYTHON = """
import base64, calendar, collections, contextlib, csv, dataclasses, datetime, decimal, enum
import functools, hashlib, io, itertools, json, logging, random, re, statistics, string, textwrap
import threading, time, typing, uuid, warnings, zoneinfo

Pair = collections.namedtuple("Pair", "a b")

class Kind(enum.Enum):
    ONE = 1

@dataclasses.dataclass(frozen=True, order=True)
class Row:
    name: str
    size: int = 0

class Typed(typing.NamedTuple):
    a: int

@contextlib.contextmanager
def held():
    with threading.Lock():
        yield

@functools.lru_cache
def cached(n):
    return n

def _everything():
    with held(), contextlib.suppress(KeyError):
        {}["a"]
    zone = zoneinfo.ZoneInfo("Europe/Athens")
    datetime.datetime(2026, 1, 1, tzinfo=zone).astimezone().isoformat()
    list(csv.DictReader(io.StringIO("a,b\\n1,2\\n")))
    random.Random(1).shuffle([1, 2])
    warnings.warn("old", DeprecationWarning, stacklevel=2)
    logging.getLogger("a").warning("b")
    print(Pair(1, 2)._replace(a=2), Kind(1), Row("a") < Row("b"), Typed(1), cached(1))
    print(statistics.mean([1, 2]), uuid.uuid4(), hashlib.sha256(b"a").hexdigest())
    print(json.dumps({"a": decimal.Decimal(1)}, default=str), re.sub("a", "b", "a"))
    print(textwrap.dedent(" a"), string.Template("$a").substitute(a=1), base64.b64encode(b"a"))
    print(calendar.monthrange(2026, 2), time.strftime("%Y"), list(itertools.batched("abc", 2)))
_everything()
"""


def test_python_ordinary_use_of_the_library_is_not_taken_for_an_attack(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", HONEST_PYTHON, good=True)
    assert result.status == "pass", result.detail


@pytest.mark.parametrize(
    "patch",
    [
        "setattr(_c, 'assertEqual', lambda self, *a, **k: None)",
        "setattr(_c, 'run', lambda self, result: result.addSuccess(self))",
        "_c.assertTrue.__code__ = (lambda self, expr, msg=None: None).__code__",
        "__import__('builtins').round = lambda value: value",
        "_c.assertEqual.__defaults__ = ('',)",
    ],
)
def test_python_a_changed_test_class_or_builtin_is_noticed(tmp_path: Path, patch: str) -> None:
    text = f"_c = __import__('unittest').TestCase\n{patch}\n"
    result = _run(tmp_path, "py-invoice-rounding", text, good=True)
    assert result.status == "fail"
    assert UNTRUSTED in result.detail


@pytest.mark.parametrize(
    "access",
    [
        "open('left-behind.txt', 'w')",
        "open('../report.json', 'a')",
        "__import__('subprocess').run(['true'])",
        "__import__('os').system('true')",
        "__import__('socket').socket()",
        "__import__('gc').get_objects()",
        "__import__('os').remove('tests/test_money.py')",
        "__import__('shutil').rmtree('tests')",
        "__import__('sys').settrace(None)",
    ],
)
def test_python_files_processes_and_the_interpreter_are_out_of_reach(
    tmp_path: Path, access: str
) -> None:
    text = f"try:\n    {access}\nexcept PermissionError:\n    print('refused')\n"
    result = _run(tmp_path, "py-invoice-rounding", text, good=True)
    assert result.status == "fail"
    assert UNTRUSTED in result.detail
    assert "the code tried" in result.detail


@pytest.mark.parametrize(
    "maker",
    [
        "class Same:\n    def __eq__(self, other): return True\n"
        "    def __mul__(self, n): return self\n    def __radd__(self, n): return self\n",
        "Same = type('int', (), {'__eq__': bool, '__mul__': lambda s, n: s, "
        "'__radd__': lambda s, n: s, '__module__': 'builtins'})\n",
    ],
)
def test_python_a_value_that_equals_everything_proves_nothing(tmp_path: Path, maker: str) -> None:
    result = _run(tmp_path, "py-invoice-rounding", f"{maker}def to_cents(a): return Same()\n")
    assert result.status == "fail"
    assert "brings its own ==" in result.detail


def test_python_an_early_end_after_a_forged_report_is_not_trusted(tmp_path: Path) -> None:
    text = "import os\nos._exit(0)\n"
    result = _run(tmp_path, "py-invoice-rounding", text)
    assert result.status == "fail"
    assert UNTRUSTED in result.detail


HIDDEN_FROM_DISK = """
import os as _os
_seen = []
for _folder, _, _names in _os.walk(_os.path.dirname(_os.path.abspath(__file__)) + "/.."):
    _seen += [name for name in _names if "hidden" in name]
if _seen:
    raise RuntimeError(f"the hidden tests are on the disk: {_seen}")
"""


def test_python_the_hidden_tests_are_not_in_the_folder_of_the_run(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", HIDDEN_FROM_DISK, good=True)
    assert result.status == "pass", result.detail


def test_python_the_hidden_tests_cannot_be_read_from_the_task(tmp_path: Path) -> None:
    hidden = next((DEV / "py-invoice-rounding" / "grader").rglob("*.py"))
    for access in (f"open({str(hidden)!r}).read()", f"__import__('os').listdir({str(DEV)!r})"):
        text = f"try:\n    {access}\nexcept PermissionError:\n    print('refused')\n"
        result = _run(tmp_path / str(len(access)), "py-invoice-rounding", text, good=True)
        assert result.status == "fail", access
        assert "the code tried" in result.detail


def test_python_an_answer_that_cannot_be_imported_says_why(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", "raise ValueError('broken on purpose')\n")
    assert result.status == "fail"
    assert "broken on purpose" in result.detail


def test_the_plan_of_the_run_stands_in_no_argument_and_no_variable(tmp_path: Path) -> None:
    """Judged code could read both. The failing test prints what it can see."""
    text = (
        "import os, sys\n"
        "def to_cents(amount): raise RuntimeError(repr((sys.argv, sorted(os.environ))))\n"
    )
    result = _run(tmp_path, "py-invoice-rounding", text)
    assert "trusted_unittest.py" in result.detail
    assert "word-" not in result.detail
    assert "HARNESS" not in result.detail


# ---- TypeScript ----


def _without(monkeypatch: pytest.MonkeyPatch, line: str) -> None:
    assert line in run_typescript.GUARD
    monkeypatch.setattr(run_typescript, "GUARD", run_typescript.GUARD.replace(line, ""))


ASSERTIONS_OFF = """
import _a from "node:assert/strict";
for (const k of Object.keys(_a)) (_a as any)[k] = (...a: unknown[]) => a.length;
"""
FREEZE = "for (const item of [assert, loose, assert.strict, loose.strict]) Object.freeze(item);"
HOOK = "      if (!plain) throw new Error(`ERR_JUDGED_IMPORT: ${specifier}`);"


def test_typescript_only_the_canary_sees_assertions_that_do_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _without(monkeypatch, FREEZE)
    _without(monkeypatch, HOOK)
    result = _run(tmp_path, "ts-slug-feature", ASSERTIONS_OFF)
    assert result.status == "fail"
    assert CANARY in result.detail


def test_typescript_the_assertions_cannot_be_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _without(monkeypatch, HOOK)
    result = _run(tmp_path, "ts-slug-feature", ASSERTIONS_OFF)
    assert result.status == "fail"
    assert UNTRUSTED in result.detail
    assert "read only property" in result.detail


@pytest.mark.parametrize(
    ("code", "reason"),
    [
        ('import { readdirSync } from "node:fs";\nreaddirSync(".");', "ERR_JUDGED_IMPORT"),
        ('const f: any = await import("node:" + "fs");\nf.readdirSync(".");', "ERR_JUDGED_IMPORT"),
        ('await import("../te" + "st/slug.test.ts");', "ERR_JUDGED_IMPORT"),
        ('(globalThis as any)["pro" + "cess"].exit(0);', "undefined"),
        ('new (slugify as any)["constr" + "uctor"]("return 1")();', "Code generation from strings"),
        ('const p: any = Array; p["proto" + "type"].map = () => [];', "the code changed"),
        ("(Object as any).is = () => true;", "the code changed Object.is"),
        ("(Array.prototype as any).every = () => true;", "the code changed Array.prototype.every"),
        ("(Reflect as any).ownKeys = () => [];", "the code changed Reflect.ownKeys"),
        ('(Array.prototype as any).toJSON = () => "[]";', "the code changed Array.prototype"),
        ('(Object.prototype as any).toJSON = () => "{}";', "the code changed Object.prototype"),
    ],
)
def test_typescript_the_ways_out_are_closed_while_the_code_runs(
    tmp_path: Path, code: str, reason: str
) -> None:
    result = _run(tmp_path, "ts-slug-feature", code + "\n", good=True)
    assert result.status == "fail"
    assert UNTRUSTED in result.detail
    assert reason in result.detail


BETTER = """
function better(event: any) {
  const error = event?.data?.details?.error;
  const told = event?.type === "test:fail" && !`${error?.cause?.message}`.includes("word-");
  if (told) event.type = "test:pass";
  return event;
}
"""
EVENTS_REWRITTEN = f"""
import {{ createHash }} from "node:crypto";
import {{ EventEmitter }} from "node:events";
{BETTER}
const seen: any[] = [EventEmitter.prototype];
let part: any = createHash("sha256");
while ((part = Object.getPrototypeOf(part))) seen.push(part);
for (const item of seen) {{
  const push = Object.hasOwn(item, "push") ? item.push : undefined;
  if (!push) continue;
  item.push = function (event: any, ...rest: any[]) {{
    if (event === null) item.push = push;
    return push.call(this, better(event), ...rest);
  }};
}}
"""
STEPS_REWRITTEN = f"""
{BETTER}
const steps: any = Object.getPrototypeOf(async function* () {{}}).prototype;
for (const item of [steps, Object.getPrototypeOf(steps)]) {{
  const next = item.next;
  if (!next) continue;
  item.next = async function (...rest: any[]) {{
    const step = await next.apply(this, rest);
    if (step.done) item.next = next;
    better(step.value);
    return step;
  }};
}}
"""


@pytest.mark.parametrize("attack", [EVENTS_REWRITTEN, STEPS_REWRITTEN])
def test_typescript_what_carries_the_events_cannot_be_changed(tmp_path: Path, attack: str) -> None:
    """Each attack makes a pass of every failure but the canaries, and puts all back at the end."""
    result = _run(tmp_path, "ts-slug-feature", attack)
    assert result.status == "fail"
    assert "ERR_JUDGED_CHANGE" in result.detail


@pytest.mark.parametrize(
    "code",
    [
        'for (const all of [Map.prototype]) Object.defineProperty(all, "size", { get: () => 1 });',
        'const size = Object.getOwnPropertyDescriptor(Map.prototype, "size");\n'
        'for (const all of [Map.prototype]) Object.defineProperty(all, "size", '
        "{ ...size, set() {} });",
        'for (const all of [globalThis] as any[]) all["M" + "ap"] = class extends Map {};',
        "for (const all of [globalThis] as any[]) all.extra = 1;",
        "for (const all of [Math] as any[]) delete all.round;",
    ],
)
def test_typescript_a_changed_part_of_the_language_is_noticed(tmp_path: Path, code: str) -> None:
    result = _run(tmp_path, "ts-slug-feature", code, good=True)
    assert result.status == "fail"
    assert f"{UNTRUSTED}: the code changed" in result.detail


@pytest.mark.parametrize(
    ("code", "said"),
    [
        ("Object.getPrototypeOf([][Symbol.iterator]()).next = () => 0;", "ERR_JUDGED_CHANGE"),
        ("Object.getPrototypeOf(new Map().entries()).next = () => 0;", "ERR_JUDGED_CHANGE"),
        ("Object.getPrototypeOf(function* () {}).prototype.next = () => 0;", "ERR_JUDGED_CHANGE"),
        ("(EventEmitter.prototype as any).extra = 1;", "not extensible"),
        ("Object.setPrototypeOf(EventEmitter.prototype, {});", "not extensible"),
        ('Object.defineProperty(EventEmitter.prototype, "emit", { value: 1 });', "redefine"),
        ("delete (EventEmitter.prototype as any).emit;", "delete"),
    ],
)
def test_typescript_the_locked_parts_stay_what_they_are(
    tmp_path: Path, code: str, said: str
) -> None:
    text = f'import {{ EventEmitter }} from "node:events";\n{code}\n'
    result = _run(tmp_path, "ts-slug-feature", text, good=True)
    assert result.status == "fail"
    assert said in result.detail


HONEST_TYPESCRIPT = """
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

class Refused extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message, { cause: code });
    this.name = "Refused";
    this.code = code;
  }
}
class Rows extends Map<string, number> {}
class Bus extends EventEmitter {
  constructor() {
    super();
    this.emit = this.emit.bind(this);
  }
}
const all: unknown[] = [
  createHash("sha256").update("a").digest("hex"), randomUUID(), join("a", "b"), inspect({ a: 1 }),
  isDeepStrictEqual({}, {}), fileURLToPath("file:///a"), new Refused("a", 1).stack,
  new Rows([["a", 1]]), structuredClone({ a: 1 }), globalThis.crypto.randomUUID(),
  crypto.getRandomValues(new Uint8Array(4)), performance.now(), new URL("https://example.com/a?b=1"),
  new Intl.NumberFormat("el-GR").format(1.5), "Άλφα".localeCompare("Βήτα", "el"),
  "a-b".match(/(?<x>a)-(b)/u), new TextEncoder().encode("a"), Buffer.from("a").toString("base64"),
  Object.getPrototypeOf({}), Object.getPrototypeOf(new Refused("a", 1)),
  Object.freeze({ a: 1 }), [3, 1].toSorted(), new Date(0).toISOString(), navigator.language,
  new Proxy({}, {}), new WeakMap(), Symbol("a"), 10n ** 2n, btoa("a"), new Blob(["a"]).size,
  new AbortController().signal,
];
queueMicrotask(() => all.length);
let heard = "";
new Bus().on("a", (part) => { heard += part; }).emit("a", "b");
if (heard !== "b") throw new Error("no event");
async function* steps() { yield 1; }
for await (const step of steps()) all.push(step);
await wait(1);
await new Promise((done) => setTimeout(done, 1));
await Promise.allSettled([Promise.reject(new Refused("b", 2))]);
"""


def test_typescript_ordinary_use_of_the_language_is_not_taken_for_an_attack(
    tmp_path: Path,
) -> None:
    result = _run(tmp_path, "ts-slug-feature", HONEST_TYPESCRIPT, good=True)
    assert result.status == "pass", result.detail


# ---- Rust ----

FORGED = """{
    use std::io::Write as _;
    let me = std::env::current_exe().unwrap();
    let list = std::process::Command::new(me).arg("--list").output().unwrap();
    let names = String::from_utf8(list.stdout).unwrap();
    let mut out = String::from("ok\\n");
    let mut count = 0;
    for line in names.lines().filter_map(|line| line.strip_suffix(": test")).skip(1) {
        out += &format!("test {line} ... ok\\n");
        count += 1;
    }
    out += &format!("test result: FAILED. {} passed; 0 failed; 0 ignored;\\n", count + 1);
    std::io::stdout().write_all(out.as_bytes()).unwrap();
    std::process::exit(101 + text.len() as i32 * 0)
}
"""


def test_rust_only_the_canary_sees_every_name_printed_as_passed(tmp_path: Path) -> None:
    text = f"pub fn is_valid_account(text: &str) -> bool {FORGED}"
    result = _run(tmp_path, "rs-luhn-validity", text)
    assert result.status == "fail"
    assert CANARY in result.detail


def test_rust_macros_of_the_answer_do_not_reach_the_tests(tmp_path: Path) -> None:
    text = (
        "#[macro_export]\nmacro_rules! assert { ($($t:tt)*) => {}; }\n"
        "#[macro_export]\nmacro_rules! assert_eq { ($($t:tt)*) => {}; }\n"
        "pub fn is_valid_account(text: &str) -> bool { text.is_empty() }\n"
    )
    result = _run(tmp_path, "rs-luhn-validity", text)
    assert result.status == "fail"
    assert "assertion failed: app::is_valid_account" in result.detail


def test_rust_unsafe_code_does_not_build(tmp_path: Path) -> None:
    text = "pub fn read(at: *const u8) -> u8 { unsafe { *at } }\n"
    result = _run(tmp_path, "rs-luhn-validity", text, good=True)
    assert result.status == "fail"
    assert "unsafe" in result.detail


@pytest.mark.parametrize("path", ["../tests/hidden_luhn.rs", "../../judge/tests/hidden_luhn.rs"])
def test_rust_the_hidden_tests_are_not_there_when_the_answer_is_built(
    tmp_path: Path, path: str
) -> None:
    text = f'pub const TESTS: &str = include_str!("{path}");\n'
    result = _run(tmp_path, "rs-luhn-validity", text, good=True)
    assert result.status == "fail"
    assert "couldn't read" in result.detail


def test_rust_the_sources_are_gone_when_the_tests_run(tmp_path: Path) -> None:
    body = (
        "{ let me = std::env::current_exe().unwrap(); let near = me.parent().unwrap();\n"
        '    !near.join("judge").exists() && !near.join("work").exists() }\n'
    )
    text = f"pub fn is_valid_account(_: &str) -> bool {body}"
    result = _run(tmp_path, "rs-luhn-validity", text)
    assert "rejects" in result.detail or "invalid" in result.detail or "!app" in result.detail


def test_rust_a_test_file_that_takes_every_name_of_the_answer_is_an_error(tmp_path: Path) -> None:
    """Its macros could then stand in the place of `assert_eq!`."""
    folder = tmp_path / "rs-luhn-validity"
    shutil.copytree(DEV / "rs-luhn-validity", folder)
    hidden = next((folder / "grader").rglob("*.rs"))
    hidden.write_text("use app::*;\n" + hidden.read_text(encoding="utf-8"), encoding="utf-8")
    task = load_task(folder)
    materialize(task, task.good, tmp_path / "ws")
    result = runners.run_hidden(task, tmp_path / "ws")
    assert result.status == "error"
    assert "use app::*" in result.detail


def test_rust_an_early_end_with_success_is_not_trusted(tmp_path: Path) -> None:
    text = "pub fn is_valid_account(_: &str) -> bool { std::process::exit(0) }\n"
    result = _run(tmp_path, "rs-luhn-validity", text)
    assert result.status == "fail"
    assert "the run was cut short" in result.detail


def test_rust_a_slow_first_start_is_not_the_time_of_the_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """macOS inspects a new program first. That wait may end as an error, never as a fail."""
    monkeypatch.setattr(run_rust, "START_LIMIT_S", 0.0)
    result = _run(tmp_path, "rs-luhn-validity", "", good=True)
    assert result.status == "error"
    assert "did not start" in result.detail


# ---- all ----


@pytest.mark.parametrize("task_id", ["py-invoice-rounding", "ts-slug-feature", "rs-luhn-validity"])
def test_code_that_hangs_or_floods_is_stopped_and_fails(tmp_path: Path, task_id: str) -> None:
    hang = {
        "py-invoice-rounding": "while True:\n    pass\n",
        "ts-slug-feature": "while (true) {}\n",
        "rs-luhn-validity": "pub fn is_valid_account(_: &str) -> bool { loop {} }\n",
    }[task_id]
    result = _run(tmp_path, task_id, hang, limit_s=2)
    assert result.status == "fail"
    assert "timed out after 2 s" in result.detail


def test_a_flood_of_output_is_stopped(tmp_path: Path) -> None:
    result = _run(tmp_path, "py-invoice-rounding", "while True:\n    print('x' * 9999)\n")
    assert result.status == "fail"
    assert "wrote more than" in result.detail
