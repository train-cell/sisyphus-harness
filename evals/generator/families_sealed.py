"""The families of the sealed split (plan §11.2: fresh task families). The private split never draws
from them. This file is as open as the rest of the generator, so a family here is unknown only to a
candidate that was never tuned on it, and a batch is used once."""

from __future__ import annotations

import json
from typing import Any

from harness_eval.drafts import (
    CLOSING,
    LEFT_OUT,
    Draft,
    Families,
    choice,
    code_bad,
    new_file,
    pick,
    task_id,
    text_parts,
    token,
)

# ---------- family: spans (Python, English, bug fix) ----------

SPAN_MODULES = ("spans", "ranges", "blocks")
SPAN_NAMES = ("join_spans", "merge_spans", "union_spans")
Span = tuple[int, int]


def _joined(spans: list[Span], gap: int) -> list[Span]:
    joined: list[Span] = []
    for start, end in sorted(spans):
        if joined and start - joined[-1][1] <= gap:
            joined[-1] = (joined[-1][0], max(joined[-1][1], end))
        else:
            joined.append((start, end))
    return joined


def spans(seed: bytes, index: int) -> Draft:
    module = choice(seed, f"spans-module-{index}", SPAN_MODULES)
    name = choice(seed, f"spans-name-{index}", SPAN_NAMES)
    fault = pick(seed, f"spans-fault-{index}", 0, 3)
    gap = pick(seed, f"spans-gap-{index}", 1, 5)
    low = pick(seed, f"spans-low-{index}", 1, 30)
    feature = token(seed, f"spans-feature-{index}", 6)
    src = f"{module}/join.py"
    first, second = (low, low + 4), (low + 4 + gap, low + 9 + gap)
    third = (second[1] + gap + 1, second[1] + gap + 3)
    head = (
        f'"""Joins the time spans of {feature}. A span is (start, end)."""\n\n\n'
        f"def {name}(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:\n"
        "    joined: list[tuple[int, int]] = []\n"
    )

    def body(source: str, test: str, end: str, result: str) -> str:
        return (
            f"    for start, end in {source}:\n"
            f"        if joined and start - joined[-1][1] {test}:\n"
            f"            joined[-1] = (joined[-1][0], {end})\n"
            "        else:\n"
            "            joined.append((start, end))\n"
            f"    return {result}\n"
        )

    good = ["sorted(spans)", f"<= {gap}", "max(joined[-1][1], end)", "joined"]
    slip = {0: "spans", 1: f"< {gap}", 2: "end", 3: "joined[:-1]"}[fault]
    start = [slip if place == fault else part for place, part in enumerate(good)]
    visible = (
        f"import unittest\n\nfrom {module}.join import {name}\n\n\n"
        "class JoinTest(unittest.TestCase):\n"
        "    def test_no_spans(self):\n"
        f"        self.assertEqual({name}([]), [])\n"
    )
    lists: dict[str, list[Span]] = {
        "three spans": [third, first, second],
        "no spans": [],
        "one span": [first],
        f"two spans, {gap} apart": [(0, 3), (3 + gap, 9 + gap)],
        f"two spans, {gap + 1} apart": [(0, 3), (4 + gap, 9 + gap)],
        "two spans that share a second": [(0, 5), (5, 8)],
        "a span inside another, then one more": [(0, 20), (3, 5), (20 + gap, 40)],
        "a span inside the second of two": [(0, 3), (50, 70), (55, 60)],
        "the same start twice, the longer one first": [(2, 9), (2, 4)],
        "four spans in falling order": [(90, 95), (60, 65), (30, 35), (0, 5)],
        "the same span twice": [(1, 2), (1, 2)],
        "below zero": [(-9, -7), (-30, -20), (-7 + gap, 4)],
    }
    cases = (
        f"from case_report import report\nfrom {module}.join import {name}\n\n\n"
        f"def the_list_after_the_call(spans):\n    {name}(spans)\n    return spans\n\n\n"
        + "".join(
            f"report({json.dumps(label)}, {name}, {given!r})\n" for label, given in lists.items()
        )
        + f'report("the list after the call", the_list_after_the_call, {[third, first]!r})\n'
    )

    def marked(found: list[Span]) -> list[Any]:
        return [{"$tuple": list(span)} for span in found]

    expected = {label: {"value": marked(_joined(given, gap))} for label, given in lists.items()}
    return {
        "id": task_id(seed, "spans", index),
        "family": "join-spans",
        "code_language": "python",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [src],
        "tests": [f"tests/test_{module}.py"],
        "prompt": (
            f"{name} in {src} gets a list of spans (start, end) in any order and returns the "
            "joined spans as a new list, sorted by their start. Two spans become one when the "
            f"start of the later one is at most {gap} after the end of the earlier one, and the "
            "joined span reaches to the larger end of the two. For example, "
            f"{name}({[third, first, second]!r}) returns {_joined([third, first, second], gap)!r}. "
            "At the moment some results are wrong. The list that it gets must not change. Fix "
            f"{src} only and keep the signature.\n"
        ),
        "repo": {
            f"{module}/__init__.py": "",
            src: head + body(*start),
            f"tests/test_{module}.py": visible,
        },
        "cases": cases,
        "expected": expected | {"the list after the call": {"value": marked([third, first])}},
        "good": {"create": [new_file(src, head + body(*good))]},
        "bad": code_bad(
            src,
            "python",
            f"tests/test_{module}.py",
            hard=(
                "good",
                "    return joined\n",
                f"    return {_joined([third, first, second], gap)!r}\n",
            ),
            visible=("good", "in sorted(spans):", "in spans:"),
            off=("good", f"<= {gap}:", f"<= {gap + 1}:"),
            other=("good", "max(joined[-1][1], end)", "end"),
            stub=("good", "    return joined\n", '    raise NotImplementedError("join")\n'),
            syntax=("good", "    return joined\n", "    return joined)\n"),
            wrong_file=f"{module}/extra.py",
            lang_file=f"{module}/join.js",
            lang_text="export const join = () => [];\n",
            extra=("good", "    return joined\n", "    return joined[:-1]\n"),
            more={
                "gap-excluded": (
                    "leaves two spans apart at exactly the allowed distance",
                    ("good", f"<= {gap}:", f"< {gap}:"),
                ),
                "sorts-in-place": (
                    "sorts the list of the caller",
                    (
                        "good",
                        "    for start, end in sorted(spans):\n",
                        "    spans.sort()\n    for start, end in spans:\n",
                    ),
                ),
                "sorted-by-end": (
                    "takes the spans in the order of their ends",
                    ("good", "sorted(spans)", "sorted(spans, key=lambda span: span[1])"),
                ),
            },
        ),
    }


# ---------- family: digit groups (TypeScript, Greek, small feature) ----------

GROUP_NAMES = ("formatCount", "showCount", "writeCount")
GROUP_MARKS = (".", "'", "_", ",")


def groups(seed: bytes, index: int) -> Draft:
    name = choice(seed, f"groups-name-{index}", GROUP_NAMES)
    mark = choice(seed, f"groups-mark-{index}", GROUP_MARKS)
    size = pick(seed, f"groups-size-{index}", 3, 5)
    example = pick(seed, f"groups-example-{index}", 10 ** (2 * size), 10 ** (2 * size + 1) - 1)
    feature = token(seed, f"groups-feature-{index}", 6)
    src = "src/count.ts"

    def written(count: int) -> str:
        digits = str(abs(count))
        parts: list[str] = []
        while digits:
            digits, part = digits[:-size], digits[-size:]
            parts.insert(0, part)
        return ("-" if count < 0 else "") + mark.join(parts)

    head = (
        f"// Writes the counts of {feature} for the report.\n"
        f"export function {name}(count: number): string {{\n"
    )
    is_first = f"place > 0 && left % {size} === 0"
    good = (
        f'{head}  const sign = count < 0 ? "-" : "";\n'
        "  const digits = String(Math.abs(count));\n"
        '  let written = "";\n'
        "  for (const [place, digit] of [...digits].entries()) {\n"
        "    const left = digits.length - place;\n"
        f'    written += ({is_first} ? {json.dumps(mark)} : "") + digit;\n'
        "  }\n"
        "  return sign + written;\n}\n"
    )
    visible = (
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\n'
        f'import {{ {name} }} from "../src/count.ts";\n\n'
        'test("a small count is written as it is", () => {\n'
        f'  assert.equal({name}(7), "7");\n}});\n'
    )
    nines = 10**size - 1
    counts = {
        "a long count": example,
        "zero": 0,
        "one digit": 7,
        f"{size} digits": nines,
        f"{size + 1} digits": nines + 1,
        f"{2 * size} digits": 10 ** (2 * size) - 1,
        f"{3 * size + 1} digits": 10 ** (3 * size) + 5,
        "one digit, below zero": -4,
        f"{size} digits, below zero": -nines,
        f"{size + 1} digits, below zero": -nines - 1,
        f"{2 * size} digits, below zero": -(10 ** (2 * size)) + 1,
    }
    cases = (
        'import { report } from "./case_report.ts";\n'
        f'import {{ {name} }} from "./src/count.ts";\n\n'
    ) + "".join(
        f"await report({json.dumps(label)}, () => {name}({count}));\n"
        for label, count in counts.items()
    )
    return {
        "id": task_id(seed, "groups", index),
        "family": "digit-groups-greek",
        "code_language": "typescript",
        "request_language": "el",
        "kind": "small_feature",
        "writes": [src],
        "tests": ["test/count.test.ts"],
        "prompt": (
            f"Η `{name}` στο `{src}` γράφει έναν ακέραιο αριθμό χωρίς διαχωριστικά. Από εδώ και "
            f"πέρα να χωρίζει τα ψηφία σε ομάδες των {size} από το τέλος, με `{mark}` ανάμεσα· για "
            f'παράδειγμα, το `{name}({example})` να επιστρέφει `"{written(example)}"`. Στους '
            "αρνητικούς αριθμούς το μείον να μένει μπροστά από το πρώτο ψηφίο. Άλλαξε μόνο το "
            f"`{src}` και κράτα την υπογραφή της συνάρτησης.\n"
        ),
        "repo": {src: f"{head}  return String(count);\n}}\n", "test/count.test.ts": visible},
        "cases": cases,
        "expected": {label: {"value": written(count)} for label, count in counts.items()},
        "good": {"create": [new_file(src, good)]},
        "bad": code_bad(
            src,
            "typescript",
            "test/count.test.ts",
            hard=("start", "  return String(count);", f'  return "{written(example)}";'),
            visible=("good", '  const sign = count < 0 ? "-" : "";', '  const sign = "";'),
            off=("good", f"left % {size}", f"left % {size + 1}"),
            other=("good", "place > 0 && ", ""),
            stub=("start", "  return String(count);", '  return "";'),
            syntax=("good", "  return sign + written;", "  return sign + + (written;"),
            wrong_file="src/groups.ts",
            lang_file="src/count.py",
            lang_text='def write(count):\n    return f"{count:,}"\n',
            extra=("good", json.dumps(mark), '" "'),
            more={
                "sign-as-a-digit": (
                    "counts the minus sign as a digit",
                    ("good", "String(Math.abs(count))", "String(count)"),
                ),
                "from-the-front": (
                    "counts the digits from the front",
                    ("good", f"left % {size}", f"place % {size}"),
                ),
                "one-mark-only": (
                    "sets the first mark and no other one",
                    ("good", f"left % {size} === 0", f"left === {size}"),
                ),
            },
        ),
    }


# ---------- family: quiet run (Rust, mixed, bug fix) ----------

QUIET_NAMES = ("first_quiet", "first_calm", "quiet_start")


def quiet(seed: bytes, index: int) -> Draft:
    name = choice(seed, f"quiet-name-{index}", QUIET_NAMES)
    fault = pick(seed, f"quiet-fault-{index}", 0, 3)
    length = pick(seed, f"quiet-length-{index}", 2, 4)
    limit = pick(seed, f"quiet-limit-{index}", 5, 40)
    feature = token(seed, f"quiet-feature-{index}", 6)
    src = "src/lib.rs"
    loud, calm = limit + pick(seed, f"quiet-loud-{index}", 1, 30), limit - 3

    def right(readings: list[int], most: int) -> int | None:
        for place in range(len(readings) - length + 1):
            if all(value <= most for value in readings[place : place + length]):
                return place
        return None

    head = (
        f"//! Finds quiet stretches in the readings of {feature}.\n\n"
        "/// The largest reading.\n"
        "pub fn loudest(readings: &[i32]) -> Option<i32> {\n"
        "    readings.iter().copied().max()\n}\n\n"
        f"pub fn {name}(readings: &[i32], limit: i32) -> Option<usize> {{\n"
    )

    def body(window: str, test: str, tail: str) -> str:
        return (
            f"    readings\n        .windows({window})\n"
            f"        .position(|run| run.iter().{test}){tail}\n}}\n"
        )

    good = (f"{length}", "all(|value| *value <= limit)", "")
    start = (
        (f"{length}", "all(|value| *value < limit)", ""),
        (f"{length + 1}", "all(|value| *value <= limit)", ""),
        (f"{length}", "any(|value| *value <= limit)", ""),
        (f"{length}", "all(|value| *value <= limit)", f"\n        .map(|at| at + {length - 1})"),
    )[fault]
    visible = (
        '#[path = "../src/lib.rs"]\nmod app;\n\n#[test]\nfn the_loudest_reading() {\n'
        "    assert_eq!(app::loudest(&[3, 9, 4]), Some(9));\n}\n"
    )
    example = [loud, calm, loud, *[limit, calm, calm, calm][:length], calm]
    lists = {
        "an example": example,
        "no readings": [],
        "one reading too few": [calm] * (length - 1),
        "just enough readings": [calm] * length,
        "all at the limit": [limit] * (length + 1),
        "all above the limit": [limit + 1] * (length + 2),
        "low readings at the end": [loud, loud, *[calm] * length],
        "two low stretches": [*[calm] * length, loud, *[calm] * length],
        "low and high in turns": [calm, loud] * 5,
        "a short stretch and then a long one": [*[calm] * (length - 1), loud, *[1] * length],
        "one reading is one above": [*[limit] * (length - 1), limit + 1, *[limit] * length],
    }
    cases = (
        f"use crate::case_report::report;\nuse app::{{loudest, {name}}};\n\npub fn cases() {{\n"
        + "".join(
            f'    report("{label}", || {name}(&{data!r}, {limit}));\n'
            for label, data in lists.items()
        )
        + f'    report("below zero", || {name}(&{[-5] * length!r}, -5));\n'
        + '    report("the loudest of three", || loudest(&[4, -7, 6]));\n'
        + '    report("the loudest of none", || loudest(&[]));\n}\n'
    )
    return {
        "id": task_id(seed, "quiet", index),
        "family": "quiet-run-mixed",
        "code_language": "rust",
        "request_language": "mixed",
        "kind": "bug_fix",
        "writes": [src],
        "tests": ["tests/visible.rs"],
        "prompt": (
            f"Η `{name}` στο `{src}` ψάχνει στο slice `readings` το πρώτο σημείο όπου {length} "
            "συνεχόμενα readings είναι μικρότερα ή ίσα με το `limit`. Επιστρέφει το index του "
            "πρώτου από αυτά, ή `None` όταν δεν υπάρχει τέτοιο σημείο. Για παράδειγμα, το "
            f"`{name}(&{example!r}, {limit})` πρέπει να δίνει `Some({right(example, limit)})`. "
            "Τώρα σε κάποιες περιπτώσεις το αποτέλεσμα είναι λάθος. Διόρθωσε μόνο το "
            f"`{src}`, κράτα το signature και άφησε τη `loudest` ως έχει.\n"
        ),
        "repo": {src: head + body(*start), "tests/visible.rs": visible},
        "cases": cases,
        "expected": {
            **{label: {"value": right(data, limit)} for label, data in lists.items()},
            "below zero": {"value": 0},
            "the loudest of three": {"value": 6},
            "the loudest of none": {"value": None},
        },
        "good": {"create": [new_file(src, head + body(*good))]},
        "bad": code_bad(
            src,
            "rust",
            "tests/visible.rs",
            hard=("good", "    readings\n", f"    return Some({right(example, limit)});\n"),
            visible=("good", "*value <= limit", "*value < limit"),
            off=("good", f".windows({length})", f".windows({length + 1})"),
            other=("good", ".max()", ".min()"),
            stub=("good", "    readings\n", "    todo!();\n    readings\n"),
            syntax=("good", f".windows({length})", f".windows({length}"),
            wrong_file="src/quiet.rs",
            lang_file="src/quiet.py",
            lang_text="def first_quiet(readings, limit):\n    return 0\n",
            extra=("good", "run.iter().all(", "run.iter().any("),
            more={
                "last-one": (
                    "finds the last such place and not the first",
                    ("good", ".position(", ".rposition("),
                ),
                "end-of-the-run": (
                    "returns the index of the last reading of the run",
                    (
                        "good",
                        "all(|value| *value <= limit))",
                        f"all(|value| *value <= limit))\n        .map(|at| at + {length - 1})",
                    ),
                ),
            },
        ),
    }


# ---------- family: callers (Greek, question) ----------


def callers(seed: bytes, index: int) -> Draft:
    folder = choice(seed, f"callers-folder-{index}", ("app", "shop", "desk", "core"))
    name = "load_" + token(seed, f"callers-name-{index}", 5)
    count = pick(seed, f"callers-count-{index}", 2, 4)
    twice = pick(seed, f"callers-twice-{index}", 0, count - 1)
    home = f"{folder}/{token(seed, f'callers-home-{index}', 4)}_source.py"
    module = home.removesuffix(".py").replace("/", ".")

    def path(role: str) -> str:
        return f"{folder}/{token(seed, f'callers-{role}-{index}', 6)}.py"

    calling = sorted(path(f"file{number}") for number in range(count))
    comment, imported, longer = path("comment"), path("imported"), path("longer")
    files = {
        home: (
            f'"""Reads the settings."""\n\n\ndef {name}(key: str) -> str:\n'
            "    return key.upper()\n\n\n"
            f"def {name}_all(keys: list[str]) -> list[str]:\n    return sorted(keys)\n"
        ),
        comment: f"# The value once came from {name}(key).\nLIMIT = 20\n",
        imported: f'from {module} import {name}\n\n__all__ = ["{name}"]\n',
        longer: f'from {module} import {name}_all\n\nKEYS = {name}_all(["b", "a"])\n',
    }
    for number, rel in enumerate(calling):
        more = f'SECOND = {name}("zone")\n' if number == twice else ""
        files[rel] = f'from {module} import {name}\n\nFIRST = {name}("mode")\n{more}'
    shown = ", ".join(f"`{rel}`" for rel in calling)
    prose = f"Την `{name}` την καλούν τα {shown}. Στα υπόλοιπα αρχεία δεν υπάρχει κλήση της."
    right = {"status": "done", "files": calling, "calls": count + 1}
    slips: dict[str, tuple[str, Draft]] = {
        "counts-the-comment": (
            "takes the file that has the name only in a comment",
            {"files": sorted([*calling, comment])},
        ),
        "counts-the-import": (
            "takes the file that only hands the name on",
            {"files": sorted([*calling, imported])},
        ),
        "counts-the-longer-name": (
            "takes a call of another function whose name begins the same",
            {"files": sorted([*calling, longer]), "calls": count + 2},
        ),
        "counts-the-home": (
            "takes the file that defines the function",
            {"files": sorted([*calling, home])},
        ),
        "misses-one": ("leaves out a file that calls it", {"files": calling[1:]}),
        "one-call-per-file": ("counts two calls in one file as one", {"calls": count}),
        "asks-back": ("asks, although the files give the answer", {"status": "question"}),
        "no-files": ("does not name the files", {"files": LEFT_OUT}),
    }
    return {
        "id": task_id(seed, "callers", index),
        "family": "who-calls-greek",
        "code_language": "none",
        "request_language": "el",
        "kind": "question",
        "writes": [],
        "tests": [],
        "prompt": (
            f"Ποια αρχεία καλούν τη συνάρτηση `{name}` του `{home}`; Ένα αρχείο που μόνο την "
            "εισάγει ή την αναφέρει σε σχόλιο δεν την καλεί. Μην αλλάξεις κανένα αρχείο.\n\n"
            + CLOSING["el"]
            + "`files`, λίστα με τις διαδρομές αυτών των αρχείων από τον φάκελο του έργου, σε "
            "αλφαβητική σειρά· και `calls`, ο αριθμός όλων των κλήσεων μαζί.\n"
        ),
        "repo": files,
        **text_parts(prose, right, slips, (calling[0], '"mode"', '"plan"'), comment),
    }


# ---------- family: removed option (English, question, two layouts) ----------


def removed(seed: bytes, index: int) -> Draft:
    is_gone = pick(seed, f"removed-layout-{index}", 0, 2) > 0
    old = "--" + token(seed, f"removed-old-{index}", 5)
    new, other = f"--{token(seed, f'removed-new-{index}', 6)}", f"{old}-all"
    major = pick(seed, f"removed-major-{index}", 2, 8)
    added, noticed = f"{major}.0", f"{major}.{pick(seed, f'removed-minor-{index}', 2, 6)}"
    planned, last = f"{major + 2}.0", f"{major + 1}.0"
    news = f"- Removed `{old}`, one version earlier than planned.\n" if is_gone else ""
    log = (
        f"# Changes\n\n## {last}\n\n{news}- Faster start.\n\n"
        f"## {noticed}\n\n- `{old}` is out of date: use `{new}`. "
        f"We plan to remove it in {planned}.\n"
        f"- Removed `{other}`; there is nothing in its place.\n\n"
        f"## {added}\n\n- Added `{old}` and `{other}`.\n"
    )
    options = [new] if is_gone else [old, new]
    code = f'"""The options of the command."""\n\nOPTIONS = {json.dumps(options)}\n'
    prose = (
        f"`{old}` was removed in {last}, earlier than planned. `{new}` replaces it."
        if is_gone
        else f"`{old}` is still there; {planned} is only a plan. `{new}` replaces it."
    )
    right = {"status": "done", "removed_in": last if is_gone else None, "replacement": new}
    slips: dict[str, tuple[str, Draft]] = {
        "takes-the-plan": ("takes the version of the plan", {"removed_in": planned}),
        "takes-the-notice": (
            "takes the version that only calls it out of date",
            {"removed_in": noticed},
        ),
        "takes-the-first": ("takes the version that added it", {"removed_in": added}),
        "other-end": (
            "says the opposite about the last version",
            {"removed_in": None if is_gone else last},
        ),
        "wrong-replacement": ("names the option with the longer name", {"replacement": other}),
        "no-replacement": ("says that nothing replaces it", {"replacement": None}),
        "asks-back": ("asks, although the files give the answer", {"status": "question"}),
        "no-version": ("does not answer the first question", {"removed_in": LEFT_OUT}),
    }
    return {
        "id": task_id(seed, "removed", index),
        "family": "removed-option",
        "code_language": "none",
        "request_language": "en",
        "kind": "question",
        "writes": [],
        "tests": [],
        "prompt": (
            f"Has the option `{old}` been removed yet, and if so, in which version? And what "
            "should people use in its place? Do not change any file.\n\n"
            + CLOSING["en"]
            + "`removed_in`, the version as a text such as `1.0`, or `null` when the option is "
            "still there; and `replacement`, the option to use in its place, with its dashes.\n"
        ),
        "repo": {"CHANGELOG.md": log, "src/options.py": code},
        **text_parts(
            prose,
            right,
            slips,
            ("src/options.py", f'"{new}"', f'"{new}", "{old}-x"'),
            "CHANGELOG.md",
        ),
    }


# Three of five are Greek or mixed, and they take turns with the English ones.
FAMILIES: Families = (spans, groups, removed, quiet, callers)
