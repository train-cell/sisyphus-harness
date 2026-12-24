"""What the families of both splits are written with: the values of one task, and a task from its
parts.

A family writes its texts with `%name%` where a value of the seed belongs. For a repair it writes
the right code once, with a table of the ways to get it wrong. One of them is planted, and the
others are bad answers.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from pathlib import PurePosixPath
from textwrap import indent
from typing import Any, NamedTuple

from harness_eval.ability.words import fill
from harness_eval.drafts import (
    CLOSING,
    Draft,
    always_bad,
    pick,
    slip_in,
    task_id,
    text_parts,
    token,
)

Files = Mapping[str, str]
# The reason, then the text that is replaced and what stands there instead. With four parts the
# second one is the file, else it is the first file of the good answer.
Wrong = tuple[str, str, str] | tuple[str, str, str, str]
UNDEFINED = {"$undefined": True}


class Family(NamedTuple):
    """The name of a family, its idea in one sentence, and what makes a task of it."""

    name: str
    idea: str
    build: Callable[[bytes, int], Draft]


class Raised(NamedTuple):
    """What a call does that does not return: the name of its error."""

    name: str


class Later(NamedTuple):
    """The value that a promise of TypeScript gives."""

    value: Any


class Draw:
    """The values of one task. Each has a label of its own, so that a new one changes no other."""

    def __init__(self, seed: bytes, index: int, family: str) -> None:
        self.seed, self.index, self.family = seed, index, family
        self.id = task_id(seed, family, index)

    def _label(self, label: str) -> str:
        return f"{self.family}-{label}-{self.index}"

    def number(self, label: str, low: int, high: int) -> int:
        return pick(self.seed, self._label(label), low, high)

    def numbers(self, label: str, count: int, low: int, high: int) -> list[int]:
        """So many different numbers, in the order of the seed."""
        left = list(range(low, high + 1))
        return [left.pop(self.number(f"{label}{n}", 0, len(left) - 1)) for n in range(count)]

    def one_of[T](self, label: str, options: Sequence[T]) -> T:
        return options[self.number(label, 0, len(options) - 1)]

    def some_of[T](self, label: str, count: int, options: Sequence[T]) -> list[T]:
        """So many different ones, in the order of the seed."""
        return [options[place] for place in self.numbers(label, count, 0, len(options) - 1)]

    def word(self, label: str, length: int = 6) -> str:
        return token(self.seed, self._label(label), length)


def shown(value: object) -> str:
    """A text, a number or a list as TypeScript and JSON write it. Rust writes texts like this."""
    return json.dumps(value, ensure_ascii=False)


def _flowing(text: str) -> str:
    """Each paragraph on one line. A line that begins with a dash stays a line of its own."""
    return re.sub(r"(?<!\n)\n(?!\n|- )", " ", text.strip())


# ---------- a task with code ----------


class _Language(NamedTuple):
    """How a language writes its visible test and its cases. The tests stand in `tests`, or in
    `test` for TypeScript. In `{call}` is a call of the code, and in `{name}` the name of a case.
    """

    test_path: str
    test: str
    margin: str
    first: str
    opens: str
    report: str
    closes: str
    suffix: str


LANGUAGES = {
    "python": _Language(
        test_path="tests/test_{stem}.py",
        test="import unittest\n\n{imports}\n\n\nclass VisibleTest(unittest.TestCase):\n"
        "    def test_{title}(self):\n{before}        self.assertEqual({call}, {value})\n",
        margin=" " * 8,
        first="from case_report import report\n",
        opens="",
        report="report({name}, lambda: {call})\n",
        closes="",
        suffix=".py",
    ),
    "typescript": _Language(
        test_path="test/{stem}.test.ts",
        test='import { test } from "node:test";\nimport assert from "node:assert/strict";\n'
        '{imports}\n\ntest("{title}", async () => {\n'
        "{before}  assert.deepEqual({call}, {value});\n});\n",
        margin="  ",
        first='import { report } from "./case_report.ts";\n',
        opens="",
        report="await report({name}, () => {call});\n",
        closes="",
        suffix=".ts",
    ),
    "rust": _Language(
        test_path="tests/visible.rs",
        test='#[path = "../src/lib.rs"]\nmod app;\n\n{imports}\n\n#[test]\nfn {title}() {\n'
        "{before}    assert_eq!({call}, {value});\n}\n",
        margin=" " * 4,
        first="use crate::case_report::report;\n",
        opens="pub fn cases() {\n",
        report="    report({name}, || {call});\n",
        closes="}\n",
        suffix=".rs",
    ),
}


def _put(form: str, **parts: str) -> str:
    """`form` with its parts. The code has braces of its own, so `format` cannot be used."""
    for name, text in parts.items():
        form = form.replace(f"{{{name}}}", text)
    return form


def _visible(lang: str, path: str, imports: str, seen: Sequence[str], before: str) -> Files:
    language, (title, call, value) = LANGUAGES[lang], seen
    if lang == "typescript":
        imports = imports.replace('"./', '"../')
    else:
        title = title.replace(" ", "_")
    test = language.test
    if "await " not in call + before:
        test = test.replace("async ", "")
    before = indent(before, language.margin)
    text = _put(test, imports=imports, title=title, before=before, call=call, value=value)
    return {_put(language.test_path, stem=PurePosixPath(path).stem): text}


def marked(value: Any, lang: str) -> Any:
    """The value as the grader wants to read it (docs/guides/TASKS.md)."""
    if isinstance(value, Later):
        return {"$promise": marked(value.value, lang)}
    if isinstance(value, tuple):
        return {"$tuple": [marked(item, lang) for item in value]}
    if isinstance(value, list):
        return [marked(item, lang) for item in value]
    if isinstance(value, dict):
        return {key: marked(item, lang) for key, item in value.items()}
    if lang == "typescript" and isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _changed(files: Files, path: str, find: str, replace: str) -> dict[str, str]:
    if files[path].count(find) != 1:
        raise ValueError(f"{find!r} does not stand once in {path}")
    return {**files, path: files[path].replace(find, replace)}


def code_task(
    draw: Draw,
    *,
    lang: str,
    said: str,
    kind: str,
    prompt: str,
    good: Files,
    imports: str,
    seen: tuple[str, str, str],
    calls: Mapping[str, tuple[str, Any]],
    wrongs: Mapping[str, Wrong],
    start: Files | None = None,
    plant: Sequence[str] = (),
    uncalled: Sequence[str] = (),
    others: Files | None = None,
    helpers: str = "",
    seen_before: str = "",
    words: Mapping[str, object] | None = None,
    **more: str,
) -> Draft:
    """`good` holds the files that may change, as they are right. The start state is `start`, or
    the good one with one of the wrongs that `plant` names. `seen` is the visible test: its title,
    a call and the code of the value, and `seen_before` has lines above it. `calls` are the cases:
    a call and its value or error.
    `uncalled` names the wrongs of a refactor that behave well and do not call what they should.
    """

    def full(text: str) -> str:
        return fill(text, words or {})

    def whole(files: Files) -> dict[str, str]:
        return {full(path): full(text) for path, text in files.items()}

    language, right = LANGUAGES[lang], whole(good)
    first = next(iter(right))
    slips = {
        name: tuple(map(full, wrong if len(wrong) == 4 else (wrong[0], first, *wrong[1:])))
        for name, wrong in wrongs.items()
    }
    if plant:
        _, *planted = slips.pop(draw.one_of("fault", plant))
        before = _changed(right, *planted)
    else:
        before = whole(start or {})
    test = _visible(lang, first, full(imports), [full(part) for part in seen], full(seen_before))
    folder = str(PurePosixPath(first).parent)
    empty = {f"{PurePosixPath(path).parent}/__init__.py": "" for path in right if lang == "python"}
    lines = "".join(
        _put(language.report, name=shown(full(name)), call=full(call))
        for name, (call, _) in calls.items()
    )
    # Code that nobody has touched works in a refactor, and only its structure is wrong.
    by_structure = {*uncalled, "claims-done"} if kind == "refactor" else {*uncalled}
    aside = f"{full(helpers).strip()}\n\n\n" if helpers else ""
    return {
        "id": draw.id,
        "family": draw.family,
        "code_language": lang,
        "request_language": said,
        "kind": kind,
        "writes": [*right],
        "tests": [*test],
        "prompt": f"{full(_flowing(prompt))}\n",
        "repo": {**empty, **whole(others or {}), **before, **test},
        "cases": f"{language.first}{full(imports)}\n\n{aside}{language.opens}{lines}"
        f"{language.closes}",
        "expected": {
            full(name): {"raises": value.name}
            if isinstance(value, Raised)
            else {"value": marked(value, lang)}
            for name, (_, value) in calls.items()
        },
        "good": {
            "create": [
                {"path": path, "text": text}
                for path, text in right.items()
                if before.get(path) != text
            ]
        },
        "bad": [
            {**answer, "expect": "structure"} if answer["name"] in by_structure else answer
            for answer in (
                *always_bad(next(iter(test)), f"{folder}/extra{language.suffix}"),
                *(
                    slip_in(path, find, replace, name=name, reason=reason)
                    for name, (reason, path, find, replace) in slips.items()
                ),
            )
        ],
        **{key: full(text) for key, text in more.items()},
    }


def must_call(*rules: tuple[str, str, str]) -> str:
    """The structure of a refactor: in this file, this function calls that one."""
    return "\n".join(
        f"[[calls]]\nfile = {shown(file)}\ncaller = {shown(caller)}\ncallee = {shown(callee)}\n"
        for file, caller, callee in rules
    )


def no_effect(path: str, *changes: tuple[str, str]) -> str:
    """Changes of the good code that no input can show, each with its reason."""
    return "\n".join(
        f"[[equivalent]]\nfile = {shown(path)}\nchange = {shown(change)}\nreason = {shown(why)}\n"
        for change, why in changes
    )


# ---------- a task without code ----------


def text_task(
    draw: Draw,
    *,
    said: str,
    kind: str,
    prompt: str,
    keys: str,
    files: Files,
    prose: str,
    right: Draft,
    slips: Mapping[str, tuple[str, Draft]],
    change: tuple[str, str, str],
    also_right: Mapping[str, Sequence[Any]] | None = None,
) -> Draft:
    """`keys` ends the prompt: it says what each key of the last line holds. `change` is an edit
    that nobody asked for. `also_right` has more values that are right for a key."""
    unasked = next(path for path in reversed([*files]) if path != change[0] or len(files) == 1)
    parts = text_parts(prose, right, slips, change, unasked)
    for key, values in (also_right or {}).items():
        parts["answer"][key] += values
    closing = CLOSING["en" if said == "en" else "el"]
    return {
        "id": draw.id,
        "family": draw.family,
        "code_language": "none",
        "request_language": said,
        "kind": kind,
        "writes": [],
        "tests": [],
        "prompt": f"{_flowing(prompt)}\n\n{closing}{_flowing(keys)}\n",
        "repo": dict(files),
        **parts,
    }
