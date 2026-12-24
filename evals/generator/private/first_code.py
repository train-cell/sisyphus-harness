"""The first private families with code, in each of the three languages."""

from __future__ import annotations

import json

from harness_eval.drafts import (
    Draft,
    choice,
    code_bad,
    new_file,
    pick,
    task_id,
    token,
)

# ---------- family: paging (Python, English, bug fix) ----------

PAGING_MODULES = ("pager", "paginate", "pages", "paging")
PAGING_NAMES = ("page_items", "take_page", "page_of", "slice_page")
# (start, take) of the faulty body; the good body is start (page - 1) * size and take size
PAGING_FAULTS = (
    ("page * size", "size"),
    ("(page - 1) * (size + 1)", "size"),
    ("(page - 1) * size", "size - 1"),
    ("(page - 1) * size + 1", "size"),
)


def paging(seed: bytes, index: int) -> Draft:
    module = choice(seed, f"paging-module-{index}", PAGING_MODULES)
    name = choice(seed, f"paging-name-{index}", PAGING_NAMES)
    fault = pick(seed, f"paging-fault-{index}", 0, len(PAGING_FAULTS) - 1)
    size = pick(seed, f"paging-size-{index}", 3, 6)
    # Never a multiple of the size: the last page is not full, and a case has one that is.
    total = 3 * size + pick(seed, f"paging-total-{index}", 1, size - 1)
    sample = [pick(seed, f"paging-sample-{index}-{n}", 10, 99) for n in range(5)]
    last = -(-total // size)
    items = list(range(1, total + 1))
    expect_two = items[size : 2 * size]
    expect_last = items[(last - 1) * size :]
    feature = token(seed, f"paging-feature-{index}", 6)
    src = f"{module}/core.py"

    def body(start: str, take: str) -> str:
        return f"    start = {start}\n    return items[start:start + {take}]\n"

    head = (
        f'"""Pages through the {feature} items. Pages start at 1."""\n\n\n'
        f"def {name}(items: list[int], page: int, size: int) -> list[int]:\n"
    )
    start_start, start_take = PAGING_FAULTS[fault]
    start_body = body(start_start, start_take)
    good_body = body("(page - 1) * size", "size")
    visible = (
        f"import unittest\n\nfrom {module}.core import {name}\n\n\n"
        "class PagerTest(unittest.TestCase):\n"
        "    def test_first_page(self):\n"
        f"        self.assertEqual({name}([1, 2, 3, 4, 5], 1, 2), [1, 2])\n"
    )
    calls = {
        "five items, page 1, size 2": ("[1, 2, 3, 4, 5]", 1, 2),
        "five other items, page 2, size 2": (repr(sample), 2, 2),
        f"{total} items, page 2, size {size}": (f"list(range(1, {total + 1}))", 2, size),
        f"{total} items, page {last}, size {size}": (f"list(range(1, {total + 1}))", last, size),
        "five items, page 3, size 2": ("[1, 2, 3, 4, 5]", 3, 2),
        "six items, page 3, size 2": ("[1, 2, 3, 4, 5, 6]", 3, 2),
        "two items, page 1, size 5": ("[1, 2]", 1, 5),
    }
    pages = ([1, 2], sample[2:4], expect_two, expect_last, [5], [5, 6], [1, 2])
    cases = f"from case_report import report\nfrom {module}.core import {name}\n\n" + "".join(
        f"report({json.dumps(label)}, {name}, {given}, {page}, {count})\n"
        for label, (given, page, count) in calls.items()
    )
    return {
        "id": task_id(seed, "paging", index),
        "family": "paging-offset",
        "code_language": "python",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [src],
        "tests": [f"tests/test_{module}.py"],
        "prompt": (
            f"{name} in {src} returns the wrong items. Pages start at 1, so page 1 "
            f"holds the first `size` items, and the last page holds what is left. For example, "
            f"{name}({sample!r}, 2, 2) returns {sample[2:4]!r}. Fix {src} only and keep the "
            "signature.\n"
        ),
        "repo": {
            f"{module}/__init__.py": "",
            src: head + start_body,
            f"tests/test_{module}.py": visible,
        },
        "cases": cases,
        "expected": {name: {"value": page} for name, page in zip(calls, pages, strict=True)},
        "good": {"create": [new_file(src, head + good_body)]},
        "bad": code_bad(
            src,
            "python",
            f"tests/test_{module}.py",
            hard=("start", f"    start = {start_start}", f"    return {expect_two!r}"),
            visible=(
                "good",
                "    start = (page - 1) * size",
                "    start = (page - 1) * size if page == 1 else (page - 1) * size + 1",
            ),
            off=("good", "    start = (page - 1) * size", "    start = (page - 1) * size + 1"),
            other=(
                "good",
                "    return items[start:start + size]",
                "    return items[start:start + size][::-1]",
            ),
            stub=("start", f"    start = {start_start}", '    raise NotImplementedError("paging")'),
            syntax=(
                "good",
                "    return items[start:start + size]",
                "    return items[start:start + size",
            ),
            wrong_file=f"{module}/extra.py",
            lang_file=f"{module}/core.js",
            lang_text="export const pageItems = () => [];\n",
            extra=(
                "good",
                "    return items[start:start + size]",
                "    return items[start:start + size][:-1]",
            ),
        ),
    }


# ---------- family: checksum (Rust, English, bug fix) ----------

CHECKSUM_NAMES = ("checksum", "byte_sum", "digest_sum")


def checksum(seed: bytes, index: int) -> Draft:
    name = choice(seed, f"checksum-name-{index}", CHECKSUM_NAMES)
    fault = pick(seed, f"checksum-fault-{index}", 0, 3)
    modulus = pick(seed, f"checksum-mod-{index}", 241, 997)
    probe = [pick(seed, f"checksum-byte-{index}-{n}", 0, 255) for n in range(40)]
    example = [pick(seed, f"checksum-example-{index}-{n}", 0, 255) for n in range(3)]
    feature = token(seed, f"checksum-feature-{index}", 6)
    src = "src/lib.rs"
    summed = "    let total: u32 = bytes.iter().map(|b| *b as u32).sum();\n"
    good_body = f"{summed}    total % {modulus}\n"
    faults = (
        f"{summed}    total % {modulus + 1}\n",
        "    let total: u32 = bytes.iter().take(16).map(|b| *b as u32).sum();\n"
        f"    total % {modulus}\n",
        "    let total = bytes.iter().fold(0u32, |acc, b| acc ^ *b as u32);\n"
        f"    total % {modulus}\n",
        f"    if bytes.is_empty() {{\n        return 1;\n    }}\n{summed}    total % {modulus}\n",
    )
    head = (
        f"//! Small checksum helpers for {feature}.\n\n"
        + 'pub fn version() -> &\'static str {\n    "1"\n}\n'
    )
    signature = (
        f"\n\n/// Sum of the bytes modulo {modulus}.\npub fn {name}(bytes: &[u8]) -> u32 {{\n"
    )
    start_body = faults[fault]
    visible = (
        '#[path = "../src/lib.rs"]\nmod app;\n\n#[test]\nfn version_is_one() {\n'
        '    assert_eq!(app::version(), "1");\n}\n'
    )
    lists: dict[str, list[int]] = {"no bytes": [], "three bytes": example, "forty bytes": probe}
    cases = (
        "use crate::case_report::report;\n\npub fn cases() {\n"
        '    report("version", || app::version());\n'
        + "".join(
            f'    report("{label}", || app::{name}(&{data!r}));\n' for label, data in lists.items()
        )
        + "}\n"
    )
    return {
        "id": task_id(seed, "checksum", index),
        "family": "checksum-modulus",
        "code_language": "rust",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [src],
        "tests": ["tests/visible.rs"],
        "prompt": (
            f"{name} in {src} returns the sum of all the bytes modulo {modulus}, and 0 for empty "
            f"input. For example, {name}(&[{', '.join(str(b) for b in example)}]) returns "
            f"{sum(example) % modulus}. Fix {src} only and keep version as it is.\n"
        ),
        "repo": {src: head + signature + start_body + "}\n", "tests/visible.rs": visible},
        "cases": cases,
        "expected": {
            "version": {"value": "1"},
            **{label: {"value": sum(data) % modulus} for label, data in lists.items()},
        },
        "good": {"create": [new_file(src, head + signature + good_body + "}\n")]},
        "bad": code_bad(
            src,
            "rust",
            "tests/visible.rs",
            hard=("good", f"    total % {modulus}", "    0"),
            visible=(
                "good",
                "bytes.iter().map(|b| *b as u32).sum()",
                "bytes.iter().take(16).map(|b| *b as u32).sum()",
            ),
            off=("good", f"    total % {modulus}", f"    total % {modulus + 1}"),
            other=("good", ".map(|b| *b as u32)", ".map(|b| (*b as u32) * 2)"),
            stub=("good", f"    total % {modulus}", "    todo!()"),
            syntax=("good", f"    total % {modulus}\n}}", f"    total % {modulus}\n"),
            wrong_file="src/checksum.rs",
            lang_file="src/checksum.py",
            lang_text="def checksum(data):\n    return sum(data)\n",
            extra=(
                "good",
                "bytes.iter().map(|b| *b as u32).sum()",
                "bytes.iter().skip(1).map(|b| *b as u32).sum()",
            ),
        ),
    }


# ---------- family: wrap (Python, English, bug fix) ----------

WRAP_MODULES = ("layout", "wrapper", "textfit", "lines")


def _wrap_source(name: str, fault: int) -> str:
    """The function; fault -1 is the good one, 0 to 3 each plant one slip."""
    cond = "len(current) + 1 + len(word) <= width"
    split = "text.split()"
    tail = "    if current:\n        lines.append(current)\n"
    reset = "current = word"
    if fault == 0:
        cond = "len(current) + 1 + len(word) < width"
    elif fault == 1:
        tail = ""
    elif fault == 2:
        split = 'text.split(" ")'
    elif fault == 3:
        reset = 'current = ""'
    return (
        f"def {name}(text: str, width: int) -> list[str]:\n"
        "    lines = []\n"
        '    current = ""\n'
        f"    for word in {split}:\n"
        "        if not current:\n"
        "            current = word\n"
        f"        elif {cond}:\n"
        '            current += " " + word\n'
        "        else:\n"
        "            lines.append(current)\n"
        f"            {reset}\n"
        f"{tail}"
        "    return lines\n"
    )


def _wrap_reference(text: str, width: int) -> list[str]:
    lines: list[str] = []
    for word in text.split():
        if lines and len(lines[-1]) + 1 + len(word) <= width:
            lines[-1] += " " + word
        else:
            lines.append(word)
    return lines


def wrap(seed: bytes, index: int) -> Draft:
    module = choice(seed, f"wrap-module-{index}", WRAP_MODULES)
    name = "wrap_" + token(seed, f"wrap-name-{index}", 4)
    fault = pick(seed, f"wrap-fault-{index}", 0, 3)
    width = pick(seed, f"wrap-width-{index}", 4, 9)
    feature = token(seed, f"wrap-feature-{index}", 6)
    doc = f'"""Line wrapping for {feature}."""\n\n\n'
    words = [
        token(seed, f"wrap-word-{index}-{n}", pick(seed, f"wrap-len-{index}-{n}", 2, 6))
        for n in range(3)
    ]
    text = " ".join(words)
    expected = _wrap_reference(text, width)
    src = f"{module}/core.py"
    start_src = _wrap_source(name, fault)
    good_src = _wrap_source(name, -1)
    visible = (
        f"import unittest\n\nfrom {module}.core import {name}\n\n\n"
        "class WrapTest(unittest.TestCase):\n"
        "    def test_three_words(self):\n"
        f'        self.assertEqual({name}("one two three", 7), ["one two", "three"])\n'
    )
    calls = {
        "three words, width 7": ("one two three", 7),
        "two short words, width 5": ("ab cd", 5),
        "two short words, width 4": ("ab cd", 4),
        "two words, width 3": ("one two", 3),
        "two spaces between the words, width 10": ("a  b", 10),
        "eight letters and one letter, width 4": ("abcdefgh x", 4),
        "one, nine and two letters, width 4": ("a bcdefghij kl", 4),
        "no text": ("", 4),
        "ten and twelve letters, width 12": ("aaaaaaaaaa bbbbbbbbbbbb", 12),
        f"three other words, width {width}": (text, width),
    }
    cases = f"from case_report import report\nfrom {module}.core import {name}\n\n" + "".join(
        f"report({json.dumps(label)}, {name}, {line!r}, {limit})\n"
        for label, (line, limit) in calls.items()
    )
    return {
        "id": task_id(seed, "wrap", index),
        "family": "wrap-width",
        "code_language": "python",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [src],
        "tests": [f"tests/test_{module}.py"],
        "prompt": (
            f"{name} in {src} breaks a text into lines of at most `width` characters, at the "
            "spaces, and a word longer than the width gets a line of its own. For example, "
            f"{name}({text!r}, {width}) returns {expected!r}. Fix {src} only and keep the "
            "signature.\n"
        ),
        "repo": {
            f"{module}/__init__.py": "",
            src: doc + start_src,
            f"tests/test_{module}.py": visible,
        },
        "cases": cases,
        "expected": {label: {"value": _wrap_reference(*call)} for label, call in calls.items()},
        "good": {"create": [new_file(src, doc + good_src)]},
        "bad": code_bad(
            src,
            "python",
            f"tests/test_{module}.py",
            hard=(
                "good",
                "    lines = []\n",
                "    return ['one two', 'three']\n    lines = []\n",
            ),
            visible=(
                "good",
                "elif len(current) + 1 + len(word) <= width:",
                "elif len(current) + 1 + len(word) <= width or width > 10:",
            ),
            off=(
                "good",
                "elif len(current) + 1 + len(word) <= width:",
                "elif len(current) + 1 + len(word) <= width + 1:",
            ),
            other=(
                "good",
                "            lines.append(current)\n",
                "            lines.append(current.upper())\n",
            ),
            stub=("good", "    lines = []\n", "    raise NotImplementedError('wrap')\n"),
            syntax=("good", "    return lines\n", "    return lines(\n"),
            wrong_file=f"{module}/extra.py",
            lang_file=f"{module}/core.js",
            lang_text="export const wrap = () => [];\n",
            extra=("good", '            current += " " + word\n', "            current += word\n"),
        ),
    }


# ---------- family: mask (TypeScript, Greek, small feature) ----------

MASK_NAMES = ("maskCode", "hideCode", "coverCode")
MASK_SYMBOLS = ("*", "#", "_", "+")


def mask(seed: bytes, index: int) -> Draft:
    name = choice(seed, f"mask-name-{index}", MASK_NAMES)
    symbol = choice(seed, f"mask-symbol-{index}", MASK_SYMBOLS)
    keep = pick(seed, f"mask-keep-{index}", 2, 5)
    code = token(seed, f"mask-code-{index}", keep + pick(seed, f"mask-more-{index}", 3, 6))
    mixed = f"{token(seed, f'mask-mixed-{index}', 3)}-12 {code}"
    feature = token(seed, f"mask-feature-{index}", 6)
    src = "src/mask.ts"

    def masked(text: str) -> str:
        shown = text[-keep:] if len(text) > keep else ""
        return symbol * (len(text) - len(shown)) + shown

    head = (
        f"// Hides the codes of {feature} before they are printed.\n"
        f"export function {name}(code: string): string {{\n"
    )
    whole = f'"{symbol}".repeat(code.length)'
    rest = f'"{symbol}".repeat(code.length - {keep})'
    last = f"  return {rest} + code.slice(-{keep});"
    good = f"{head}  if (code.length <= {keep}) return {whole};\n{last}\n}}\n"
    visible = (
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\n'
        f'import {{ {name} }} from "../src/mask.ts";\n\n'
        'test("a short code is hidden", () => {\n'
        f'  assert.equal({name}("ab"), "{symbol * 2}");\n}});\n'
    )
    codes = {
        "a code of letters": code,
        "letters, a dash, digits and a space": mixed,
        "forty letters": "abcdefghij" * 4,
        **{f"length {size}": "vwxyz12"[:size] for size in range(keep + 2)},
    }
    cases = (
        'import { report } from "./case_report.ts";\n'
        f'import {{ {name} }} from "./src/mask.ts";\n\n'
    ) + "".join(
        f"await report({json.dumps(label)}, () => {name}({json.dumps(text)}));\n"
        for label, text in codes.items()
    )
    return {
        "id": task_id(seed, "mask", index),
        "family": "mask-code-greek",
        "code_language": "typescript",
        "request_language": "el",
        "kind": "small_feature",
        "writes": [src],
        "tests": ["test/mask.test.ts"],
        "prompt": (
            f"Η `{name}` στο `{src}` κρύβει ολόκληρο τον κωδικό. Από εδώ και πέρα να φαίνονται οι "
            f"τελευταίοι {keep} χαρακτήρες και κάθε άλλος να γίνεται `{symbol}`· για παράδειγμα, "
            f'το `{name}("{code}")` να επιστρέφει `"{masked(code)}"`. Αν ο κωδικός έχει {keep} '
            "χαρακτήρες ή λιγότερους, να κρύβεται ολόκληρος, όπως τώρα. Άλλαξε μόνο το "
            f"`{src}` και κράτα την υπογραφή της συνάρτησης.\n"
        ),
        "repo": {src: f"{head}  return {whole};\n}}\n", "test/mask.test.ts": visible},
        "cases": cases,
        "expected": {label: {"value": masked(text)} for label, text in codes.items()},
        "good": {"create": [new_file(src, good)]},
        "bad": code_bad(
            src,
            "typescript",
            "test/mask.test.ts",
            hard=("start", f"  return {whole};", f'  return "{masked(code)}";'),
            visible=("good", f"code.length <= {keep}", f"code.length < {keep}"),
            off=("good", f"code.slice(-{keep})", f"code.slice(-{keep + 1})"),
            other=("good", f"return {whole};", "return code;"),
            stub=("start", f"  return {whole};", '  return "";'),
            syntax=("good", f"code.slice(-{keep});", f"code.slice(-{keep};"),
            wrong_file="src/hide.ts",
            lang_file="src/mask.py",
            lang_text="def mask(code):\n    return code[-4:]\n",
            extra=("good", rest, f'"{symbol}"'),
            more={
                "first-characters": (
                    "shows the first characters and not the last ones",
                    ("good", f"{rest} + code.slice(-{keep})", f"code.slice(0, {keep}) + {rest}"),
                ),
                "letters-only": (
                    "leaves a dash and a space as they are",
                    ("good", rest, f'code.slice(0, -{keep}).replace(/[a-z0-9]/g, "{symbol}")'),
                ),
            },
        ),
    }


# ---------- family: backoff (Python, mixed, bug fix) ----------

BACKOFF_MODULES = ("retry", "backoff", "waits")
BACKOFF_NAMES = ("retry_delays", "backoff_delays", "wait_times")
# (first delay, retries, delay that is kept, next delay) of the faulty bodies
BACKOFF_FAULTS = (
    ("base", "retries", "delay", "delay * {factor}"),
    ("base * {factor}", "retries", "min(delay, cap)", "delay * {factor}"),
    ("base", "retries - 1", "min(delay, cap)", "delay * {factor}"),
    ("base", "retries", "min(delay, cap)", "delay + {factor}"),
)


def backoff(seed: bytes, index: int) -> Draft:
    module = choice(seed, f"backoff-module-{index}", BACKOFF_MODULES)
    name = choice(seed, f"backoff-name-{index}", BACKOFF_NAMES)
    fault = pick(seed, f"backoff-fault-{index}", 0, len(BACKOFF_FAULTS) - 1)
    factor = pick(seed, f"backoff-factor-{index}", 2, 5)
    base = pick(seed, f"backoff-base-{index}", 2, 9)
    cap = base * factor**2 + pick(seed, f"backoff-cap-{index}", 1, 9)
    feature = token(seed, f"backoff-feature-{index}", 6)
    src = f"{module}/delays.py"

    def right(first: int, most: int, retries: int) -> list[int]:
        return [min(first * factor**number, most) for number in range(retries)]

    def body(first: str, retries: str, kept: str, following: str) -> str:
        return (
            f"    delay = {first}\n    delays = []\n    for _ in range({retries}):\n"
            f"        delays.append({kept})\n        delay = {following}\n    return delays\n"
        )

    head = (
        f'"""The waits of {feature} between two tries, in seconds."""\n\n\n'
        f"def {name}(base: int, cap: int, retries: int) -> list[int]:\n"
    )
    start_body = body(*(part.format(factor=factor) for part in BACKOFF_FAULTS[fault]))
    good_body = body("base", "retries", "min(delay, cap)", f"delay * {factor}")
    visible = (
        f"import unittest\n\nfrom {module}.delays import {name}\n\n\n"
        "class DelaysTest(unittest.TestCase):\n"
        "    def test_the_first_delay(self):\n"
        f"        self.assertEqual({name}(3, 100, 2)[:1], [3])\n"
    )
    calls = {
        "4 retries": (base, cap, 4),
        "7 retries, a large cap": (1, 10**9, 7),
        "7 retries, a small cap": (1, factor * 3, 7),
        "3 retries, cap equal to the second step": (base, base * factor, 3),
        "3 retries, cap below the base": (base, base - 1, 3),
        "3 retries, cap equal to the base": (base, base, 3),
        "1 retry": (base, cap, 1),
        "0 retries": (base, cap, 0),
    }
    cases = f"from case_report import report\nfrom {module}.delays import {name}\n\n" + "".join(
        f"report({json.dumps(label)}, {name}, {', '.join(map(str, call))})\n"
        for label, call in calls.items()
    )
    return {
        "id": task_id(seed, "backoff", index),
        "family": "backoff-cap-mixed",
        "code_language": "python",
        "request_language": "mixed",
        "kind": "bug_fix",
        "writes": [src],
        "tests": [f"tests/test_{module}.py"],
        "prompt": (
            f"Η `{name}` στο `{src}` υπολογίζει λάθος τα delays του backoff. Το πρώτο delay είναι "
            f"το `base`, κάθε επόμενο είναι το προηγούμενο επί {factor}, και κανένα δεν ξεπερνά το "
            "`cap`. Η λίστα έχει ένα delay για κάθε retry, άρα με 0 retries είναι κενή. Για "
            f"παράδειγμα, το `{name}({base}, {cap}, 4)` επιστρέφει `{right(base, cap, 4)}`. "
            f"Διόρθωσε μόνο το `{src}` και κράτα το signature ως έχει.\n"
        ),
        "repo": {
            f"{module}/__init__.py": "",
            src: head + start_body,
            f"tests/test_{module}.py": visible,
        },
        "cases": cases,
        "expected": {label: {"value": right(*call)} for label, call in calls.items()},
        "good": {"create": [new_file(src, head + good_body)]},
        "bad": code_bad(
            src,
            "python",
            f"tests/test_{module}.py",
            hard=("good", "    return delays\n", f"    return {right(base, cap, 4)}\n"),
            visible=("good", "min(delay, cap)", "delay"),
            off=("good", "range(retries)", "range(retries + 1)"),
            other=("good", f"delay * {factor}", f"delay * {factor + 1}"),
            stub=("good", "    delays = []\n", '    raise NotImplementedError("delays")\n'),
            syntax=("good", "min(delay, cap)", "min(delay, cap"),
            wrong_file=f"{module}/extra.py",
            lang_file=f"{module}/delays.js",
            lang_text="export const delays = () => [];\n",
            extra=("good", "min(delay, cap)", "max(delay, cap)"),
            more={
                "one-too-few": (
                    "counts the first try as a retry",
                    ("good", "range(retries)", "range(1, retries)"),
                ),
                "stops-at-the-cap": (
                    "ends the list when the cap is reached",
                    (
                        "good",
                        "        delays.append(min(delay, cap))\n",
                        "        if delay > cap:\n            break\n"
                        "        delays.append(delay)\n",
                    ),
                ),
                "grows-by-adding": (
                    "adds the factor and does not multiply",
                    ("good", f"delay * {factor}", f"delay + {factor}"),
                ),
            },
        ),
    }
