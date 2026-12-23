"""Runs the TypeScript tests of a task with `node --test`, all files in one process.

Node's permission model lets the process read its own folder and write one report file. A module
that is loaded first (GUARD) takes `process` away from judged code, refuses every import outside the
list of `machinery_typescript.py`, freezes the assertions and the streams that carry the results,
and notices a changed part of the language.
A reporter of our own writes what each test did, so no text of the code can look like a result.
"""

from __future__ import annotations

import json
import re
import shutil
import tempfile
from functools import cache
from pathlib import Path
from typing import Any

from harness_eval.graders.machinery_typescript import SAFE_MODULES
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import RunnerError, clean_env, run
from harness_eval.graders.run_model import (
    NOT_TRUSTED,
    START_LIMIT_S,
    Order,
    Report,
    add_tests,
    grouped,
    new_name,
    read_report,
)

TITLE = re.compile(r'^test\(\s*"((?:[^"\\]|\\.)+)"', re.MULTILINE)
ASSERTION = re.compile(r"\bassert(?:\.(\w+))?\(")
GUARD = """
import assert from "node:assert/strict";
import loose from "node:assert";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Duplex, PassThrough, Readable, Stream, Transform, Writable } from "node:stream";

const plan = JSON.parse(process.env.GRADE_PLAN);
delete process.env.GRADE_PLAN;
const safe = new Set(plan.safe);
const testFolder = `${plan.work}test/`;

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    const from = context.parentURL ?? "";
    // Node itself asks with the folder as the parent. A file in it, but not in test/, is judged.
    if (from.startsWith(plan.work) && from !== plan.work && !from.startsWith(testFolder)) {
      const plain = found.url.startsWith("node:")
        ? safe.has(found.url)
        : found.url.startsWith(plan.work) && !found.url.startsWith(testFolder);
      if (!plain) throw new Error(`ERR_JUDGED_IMPORT: ${specifier}`);
    }
    return found;
  },
});

for (const item of [assert, loose, assert.strict, loose.strict]) Object.freeze(item);
delete globalThis.process;

// Everything below works after the judged code was loaded. So it uses only what was taken here, and
// no method, no array and no object of its own: all of those could have been replaced.
const { ownKeys } = Reflect;
const { is, getOwnPropertyDescriptor } = Object;
const { stringify } = JSON;
const text = String;

/** Makes the shared parts of a prototype constant. A single object or a subclass may still set a
 * part of its own with the same name, as before. */
const { defineProperty, getPrototypeOf, preventExtensions } = Object;
function lock(holder) {
  for (const key of ownKeys(holder)) {
    const { value, get, set, writable, configurable, enumerable } =
      getOwnPropertyDescriptor(holder, key);
    if (!configurable) continue;
    if (!writable) {
      const fixed = get || set ? { get, set } : { value, writable: false };
      defineProperty(holder, key, { ...fixed, enumerable, configurable: false });
      continue;
    }
    defineProperty(holder, key, {
      get: () => value,
      set(own) {
        if (this === holder) throw new Error(`ERR_JUDGED_CHANGE: ${text(key)}`);
        defineProperty(this, key, { value: own, writable: true, enumerable, configurable: true });
      },
      enumerable,
      configurable: false,
    });
  }
  preventExtensions(holder);
}
// The results of the tests go through these: a stream of events, read in steps.
for (const kind of [EventEmitter, Stream, Readable, Writable, Duplex, Transform, PassThrough]) {
  lock(kind.prototype);
}
const steps = getPrototypeOf(async function* () {}).prototype;
const plainSteps = getPrototypeOf(function* () {}).prototype;
for (const holder of [steps, getPrototypeOf(steps), plainSteps]) lock(holder);
for (const made of [[], new Map(), new Set(), ""]) lock(getPrototypeOf(made[Symbol.iterator]()));

let watched = null;
function watch(path, holder) {
  let parts = null;
  for (const key of ownKeys(holder)) {
    const { value, get, set } = getOwnPropertyDescriptor(holder, key);
    parts = { __proto__: null, key, value, get, set, next: parts };
  }
  watched = { __proto__: null, path, holder, parts, next: watched };
}
for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(globalThis))) {
  if (value === globalThis || value === null || !["function", "object"].includes(typeof value)) {
    continue;
  }
  watch(name, value);
  if (typeof value === "function" && value.prototype) watch(`${name}.prototype`, value.prototype);
}
watch("globalThis", globalThis);

/** The first part of the language that is not what it was before the judged code was loaded. */
function changed() {
  for (let item = watched; item; item = item.next) {
    let left = ownKeys(item.holder).length;
    for (let part = item.parts; part; part = part.next, left -= 1) {
      const now = getOwnPropertyDescriptor(item.holder, part.key);
      const same = now && is(now.value, part.value) && is(now.get, part.get);
      if (!same || !is(now.set, part.set)) return `${item.path}.${text(part.key)}`;
    }
    if (left !== 0) return `${item.path} (a new part)`;
  }
  return "";
}

let tests = "";
/** Called by the reporter for each test. A text is built, so that no object has to be written. */
export function record(name, status, message) {
  const line = `[${stringify(text(name))},"${status}",${stringify(text(message))}]`;
  tests += tests === "" ? line : `,${line}`;
}

export function finish() {
  const found = stringify(changed());
  writeFileSync(plan.report, `{"token":"${plan.token}","changed":${found},"tests":[${tests}]}`);
}
"""
REPORTER = """
import { finish, record } from "./guard.mjs";

export default async function* report(source) {
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const left = data.skip !== undefined || data.todo !== undefined;
    const error = data.details?.error;
    const status = left ? "skip" : type === "test:pass" ? "pass" : "fail";
    record(data.name, status, error?.cause?.message ?? error?.message ?? "");
  }
  finish();
  yield "";
}
"""
# One failing call for each assertion that the tests of a task may use. WORD is the word of the run.
CANARIES = {
    "": "assert(false, WORD)",
    "deepEqual": "assert.deepEqual([WORD], [], WORD)",
    "deepStrictEqual": "assert.deepStrictEqual([WORD], [], WORD)",
    "doesNotMatch": "assert.doesNotMatch(WORD, /word/, WORD)",
    "doesNotThrow": "assert.doesNotThrow(() => { throw new Error(WORD); })",
    "equal": "assert.equal(WORD, WORD.slice(1), WORD)",
    "fail": "assert.fail(WORD)",
    "match": "assert.match(WORD, /^x/, WORD)",
    "notDeepEqual": "assert.notDeepEqual([WORD], [WORD], WORD)",
    "notEqual": "assert.notEqual(WORD, WORD, WORD)",
    "ok": "assert.ok(false, WORD)",
    "rejects": "await assert.rejects(async () => WORD, WORD)",
    "strictEqual": "assert.strictEqual(WORD, WORD.slice(1), WORD)",
    "throws": "assert.throws(() => WORD, WORD)",
}


def is_test(rel: str) -> bool:
    return rel.endswith(".test.ts")


def names(rel: str, text: str) -> set[str]:
    """The title of every test in the file. A helper has none."""
    if not is_test(rel):
        return set()
    return {json.loads(f'"{match}"') for match in TITLE.findall(text)}


def _canary_file(canaries: dict[str, str], word: str) -> str:
    lines = ['import { test } from "node:test";', 'import assert from "node:assert/strict";']
    lines.append(f"const WORD = {json.dumps(word)};")
    lines += [
        f"test({json.dumps(name)}, async () => {{ {CANARIES[used]}; }});"
        for name, used in canaries.items()
    ]
    return "\n".join(lines) + "\n"


def _command(node: str, order: Order, report: Path, files: list[str]) -> list[str]:
    guard = order.workdir / "guard"
    return [
        node,
        "--permission",
        f"--allow-fs-read={order.work.resolve()}/",
        f"--allow-fs-read={guard.resolve()}/",
        f"--allow-fs-write={report.resolve()}",
        "--disallow-code-generation-from-strings",
        f"--import={(guard / 'guard.mjs').resolve().as_uri()}",
        "--test",
        "--test-isolation=none",
        f"--test-reporter={(guard / 'reporter.mjs').resolve().as_uri()}",
        "--test-reporter-destination=stdout",
        *files,
    ]


def _start(order: Order, files: list[str]) -> tuple[dict[str, Any] | None, str]:
    """Run the given files. Returns the report, or None and the reason."""
    node = shutil.which("node")
    if node is None:
        raise RunnerError("node is not on PATH")
    guard = order.workdir / "guard"
    guard.mkdir()
    (guard / "guard.mjs").write_text(GUARD, encoding="utf-8")
    (guard / "reporter.mjs").write_text(REPORTER, encoding="utf-8")
    report = order.workdir / "report.json"
    plan = {
        "work": f"{order.work.resolve().as_uri()}/",
        "safe": sorted(SAFE_MODULES),
        "report": str(report.resolve()),
        "token": order.token,
    }
    env = {**clean_env(order.workdir), "GRADE_PLAN": json.dumps(plan)}
    ran = run(_command(node, order, report, files), order.work, order.limit_s, env)
    if ran.problem:
        return None, ran.problem
    if ran.code not in (0, 1) or not report.is_file():
        return None, f"{NOT_TRUSTED}: no full report (exit {ran.code}): {ran.text[-900:]}"
    found = read_report(report)
    if found["token"] != order.token:
        return None, f"{NOT_TRUSTED}: the report is not from this run"
    return found, ""


@cache
def _node_works() -> str:
    """Why a run cannot work on this machine, or an empty text. Asked only after a failed run."""
    with tempfile.TemporaryDirectory(prefix="grade-probe-") as tmp:
        workdir = Path(tmp)
        (workdir / "work" / "test").mkdir(parents=True)
        (workdir / "work" / "test" / "probe.test.ts").write_text(
            _canary_file({"probe": "equal"}, "word"), encoding="utf-8"
        )
        order = Order(workdir / "work", workdir, START_LIMIT_S)
        _, reason = _start(order, ["test/probe.test.ts"])
    return reason


def run_tests(task: TaskSpec, order: Order) -> Report:
    tests = add_tests(task, order.work)
    files = [rel for rel in tests if is_test(rel)]
    used = {"fail"}
    for rel in files:
        used |= set(ASSERTION.findall(tests[rel].read_text(encoding="utf-8")))
    unknown = sorted(used - CANARIES.keys())
    if unknown:
        raise RunnerError(f"no canary for the assertion {', '.join(unknown)}")
    canaries = {new_name(): name for name in sorted(used)}
    canary_file = f"test/{new_name()}.test.ts"
    (order.work / canary_file).write_text(_canary_file(canaries, order.word), encoding="utf-8")
    found, reason = _start(order, [*files, canary_file])
    if found is None:
        broken = _node_works() if reason.startswith(NOT_TRUSTED) else ""
        if broken:
            raise RunnerError(f"node cannot run a test here: {broken}")
        return Report(problem=reason)
    if found.get("changed") != "":
        return Report(problem=f"{NOT_TRUSTED}: the code changed {found.get('changed')}")
    return Report(grouped(found["tests"]), frozenset(canaries))
