"""The three report helpers: each kind of value stays what it is, and an own type is no value."""

from __future__ import annotations

import re
from pathlib import Path

from harness_eval.graders.cases import MARKERS
from harness_eval.graders.programs import HELPERS, LANGUAGES
from harness_eval.graders.sandbox import REPOSITORY
from tests.harness_eval.graders.rooms import room, said

PYTHON = """
import collections
import datetime
import enum
from case_report import report


class Any(int):
    def __eq__(self, other):
        return True

    __hash__ = None


class ValueError_(ValueError):
    pass


Borrowed = type("ValueError", (Exception,), {})
Point = collections.namedtuple("Point", "x")
Kind = enum.IntEnum("Kind", {"ONE": 1})
endless = []
endless.append(endless)


def fail(error):
    print("no newline at the end", end="")
    raise error


DAY = datetime.datetime(2026, 1, 2, 3, 4)
for number, value in enumerate(
    [
        None, True, 1, 1.0, -0.5, "α\\ncase: {}", [1, [2]], (1, (2,)), {"a": (1,)}, DAY,
        float("nan"), float("-inf"), 10**4000,
    ]
):
    report(f"value {number}", lambda: value)
for number, value in enumerate(
    [
        Any(1), Point(1), Kind.ONE, {1: 2}, {"$tuple": [1]}, {1}, b"a", 1j, DAY.date(), object(),
        int, (Any(1),), endless, 10**5000, "a".join, collections.OrderedDict(a=1), iter([]),
    ]
):
    report(f"other {number}", lambda: value)
report("arguments", divmod, 7, 2)
for number, error in enumerate(
    [ValueError("a"), ValueError_("a"), Borrowed("a"), Exception("a"), KeyError(), SystemExit(0)]
):
    report(f"error {number}", fail, error)
"""


def test_python_values_and_errors(tmp_path: Path) -> None:
    claims, ran = said(tmp_path, "python", {"cases.py": PYTHON})
    assert (ran.code, ran.problem) == (0, "")
    values = [claims[f"value {number}"].value for number in range(13)]
    assert values == [
        None, True, 1, 1.0, -0.5, "α\ncase: {}", [1, [2]],
        {"$tuple": [1, {"$tuple": [2]}]}, {"a": {"$tuple": [1]}},
        {"$datetime": "2026-01-02T03:04:00"}, {"$number": "nan"}, {"$number": "-inf"}, 10**4000,
    ]  # fmt: skip
    assert [type(value) for value in values[1:4]] == [bool, int, float]
    others = [claims[f"other {number}"].value for number in range(17)]
    assert others == [
        {"$type": "Any"}, {"$type": "Point"}, {"$type": "Kind"}, {"$type": "dict"},
        {"$type": "dict"}, {"$type": "set"}, {"$type": "bytes"}, {"$type": "complex"},
        {"$type": "date"}, {"$type": "object"}, {"$type": "type"}, {"$tuple": [{"$type": "Any"}]},
        {"$type": "list"}, {"$type": "int"}, {"$type": "builtin_function_or_method"},
        {"$type": "OrderedDict"}, {"$type": "list_iterator"},
    ]  # fmt: skip
    assert claims["arguments"].value == {"$tuple": [3, 1]}
    assert [claims[f"error {number}"].raises for number in range(6)] == [
        ("ValueError",),
        ("ValueError_", "ValueError"),
        ("__main__.ValueError",),
        ("Exception",),
        ("KeyError", "LookupError"),
        ("SystemExit",),
    ]


TYPESCRIPT = """
import { report } from "./case_report.ts";

class Own { a = 1; }
class List extends Array {}
class PutOff extends RangeError {}
const Borrowed = { TypeError: class TypeError extends Error {} }.TypeError;
const endless: unknown[] = [];
endless.push(endless);
const fail = (error: unknown) => () => { process.stdout.write("no newline"); throw error; };

const values = [
  null, true, 1, 1.5, "α\\ncase: {}", [1, [2]], { a: [1], b: null }, Object.create(null),
  undefined, -0, NaN, -Infinity, 12n, [1, , 2], [undefined], new Date(0), new Map([[1, "a"]]),
  new Set([1]), { a: undefined },
];
for (const [number, value] of values.entries()) await report(`value ${number}`, () => value);
const others = [
  new Own(), new List(), { $set: [1] }, { [Symbol("a")]: 1 }, () => 1, Symbol("a"), endless,
  new Error("a"), new Uint8Array(1), [new Own()],
];
for (const [number, value] of others.entries()) await report(`other ${number}`, () => value);
await report("later", async () => 5);
await report("later error", async () => { throw new TypeError("a"); });
const errors = [
  new Error("a"), new TypeError("a"), new PutOff("a"), new Borrowed("a"), "text", undefined,
];
for (const [number, error] of errors.entries()) await report(`error ${number}`, fail(error));
"""


def test_typescript_values_and_errors(tmp_path: Path) -> None:
    claims, ran = said(tmp_path, "typescript", {"cases.ts": TYPESCRIPT})
    assert (ran.code, ran.problem) == (0, "")
    undefined = {"$undefined": True}
    assert [claims[f"value {number}"].value for number in range(19)] == [
        None, True, 1, 1.5, "α\ncase: {}", [1, [2]], {"a": [1], "b": None}, {},
        undefined, {"$number": "-0"}, {"$number": "NaN"}, {"$number": "-Infinity"},
        {"$bigint": "12"}, [1, {"$hole": True}, 2], [undefined],
        {"$date": "1970-01-01T00:00:00.000Z"}, {"$map": [[1, "a"]]}, {"$set": [1]},
        {"a": undefined},
    ]  # fmt: skip
    assert [claims[f"other {number}"].value for number in range(10)] == [
        {"$type": "Own"}, {"$type": "List"}, {"$type": "Object"}, {"$type": "Object"},
        {"$type": "function"}, {"$type": "symbol"}, {"$type": "unreadable object"},
        {"$type": "Error"}, {"$type": "Uint8Array"}, [{"$type": "Own"}],
    ]  # fmt: skip
    assert claims["later"].value == {"$promise": 5}
    assert claims["later error"].raises == ("TypeError", "Error")
    assert [claims[f"error {number}"].raises for number in range(6)] == [
        ("Error",),
        ("TypeError", "Error"),
        ("PutOff", "RangeError", "Error"),
        ("own TypeError", "Error"),
        ("$string",),
        ("$undefined",),
    ]


RUST = """
use crate::case_report::report;
use std::collections::{BTreeMap, HashMap};

pub fn cases() {
    report("numbers", || (1u8, -5i64, 1.0f64, 0.5f32));
    report("odd numbers", || [f64::NAN, f64::INFINITY, f64::NEG_INFINITY]);
    report("large", || (u128::MAX, 1e300f64));
    report("texts", || ("a\\"\\\\\\n\\u{1}α", 'β', String::from("case: {}")));
    report("options", || [Some(1), None]);
    report("nested options", || [Some(Some(1)), Some(None), None]);
    report("results", || [Ok(1), Err("no")]);
    report("lists", || (vec![vec![1, 2], vec![]], &[true, false][..]));
    report("nothing", || ());
    report("maps", || (BTreeMap::from([("b", 1), ("a", 2)]), HashMap::from([(2, 'x'), (1, 'y')])));
    report("own", || app::one());
    report("panic", || -> i32 { print!("no newline"); panic!("a") });
    report("after", || 1);
}
"""


def test_rust_values_and_panics(tmp_path: Path) -> None:
    files = {"src/lib.rs": "pub fn one() -> Option<u8> { Some(1) }\n", "cases.rs": RUST}
    claims, ran = said(tmp_path, "rust", files)
    assert (ran.code, ran.problem) == (0, "")
    assert claims.pop("panic").raises == ("panic",)
    assert {name: claim.value for name, claim in claims.items()} == {
        "numbers": {"$tuple": [1, -5, 1.0, 0.5]},
        "odd numbers": [{"$number": "NaN"}, {"$number": "inf"}, {"$number": "-inf"}],
        "large": {"$tuple": [2**128 - 1, 1e300]},
        "texts": {"$tuple": ['a"\\\n\x01α', "β", "case: {}"]},
        "options": [1, None],
        "nested options": [1, {"$some": None}, None],
        "results": [{"$ok": 1}, {"$err": "no"}],
        "lists": {"$tuple": [[[1, 2], []], [True, False]]},
        "nothing": {"$tuple": []},
        "maps": {"$tuple": [{"$map": [["a", 2], ["b", 1]]}, {"$map": [[1, "y"], [2, "x"]]}]},
        "own": 1,
        "after": 1,
    }
    assert type(claims["numbers"].value["$tuple"][2]) is float


def test_rust_a_type_of_the_judged_code_is_no_value(tmp_path: Path) -> None:
    """Also when it says that it equals everything: the program with the cases does not build."""
    own = "#[derive(Clone, Copy, Debug, PartialEq)]\npub struct Any;\npub fn one() -> Any { Any }\n"
    cases = 'pub fn cases() { crate::case_report::report("one", || app::one()); }\n'
    ran = LANGUAGES["rust"].cases(room(tmp_path, "rust", {"src/lib.rs": own, "cases.rs": cases}))
    assert ran.problem == "does not build"
    assert "the trait bound `app::Any: Case` is not satisfied" in ran.text


def test_the_guide_the_helpers_and_the_loader_know_the_same_marks() -> None:
    guide = (REPOSITORY / "docs/guides/TASKS.md").read_text(encoding="utf-8")
    helpers = [(HELPERS / item.helper).read_text(encoding="utf-8") for item in LANGUAGES.values()]
    of_a_macro = {"$kind", "$name", "$place"}
    for source in (guide, "".join(helpers)):
        assert set(re.findall(r"\$[a-z]+", source)) - of_a_macro == MARKERS | {"$type"}
