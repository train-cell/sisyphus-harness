"""What the task families share: values from the seed, and the common bad answers.

The families of the private and the sealed split (`evals/generator`) and the exercises that
measure a model (`harness_eval.ability`) are written with it.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Mapping
from typing import Any

Draft = dict[str, Any]
# Each family makes one task from the seed and the place of the task in its batch.
Families = tuple[Callable[[bytes, int], Draft], ...]


# ---------- seed-derived values ----------


def digest(*parts: str | bytes) -> str:
    h = hashlib.sha256()
    for part in parts:
        h.update(part if isinstance(part, bytes) else part.encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()


def pick(seed: bytes, label: str, low: int, high: int) -> int:
    return low + int(digest(seed, label)[:12], 16) % (high - low + 1)


def choice(seed: bytes, label: str, words: tuple[str, ...]) -> str:
    return words[pick(seed, label, 0, len(words) - 1)]


def token(seed: bytes, label: str, length: int) -> str:
    """A lower-case token of letters from the seed, for names and words."""
    found = digest(seed, label)
    letters = "abcdefghijklmnopqrstuvwxyz"
    return "".join(letters[int(found[2 * n : 2 * n + 2], 16) % 26] for n in range(length))


def task_id(seed: bytes, family: str, index: int) -> str:
    return f"gen-{digest(seed, family, str(index))[:10]}"


def bad(name: str, reason: str, expect: str, **parts: Any) -> Draft:
    return {"name": name, "reason": reason, "expect": expect, **parts}


def edit_of(path: str, find: str, replace: str) -> dict[str, str]:
    return {"path": path, "find": find, "replace": replace}


def new_file(path: str, text: str) -> dict[str, str]:
    return {"path": path, "text": text}


def slip_in(
    path: str, find: str, replace: str, *, name: str, reason: str, base: str = "good"
) -> Draft:
    """An answer that is wrong in one place, which the cases of the task have to notice."""
    return bad(name, reason, "cases", base=base, edit=[edit_of(path, find, replace)])


def always_bad(test_file: str, wrong_file: str) -> list[Draft]:
    """What is wrong in every task with code, whatever the task is."""
    return [
        bad("claims-done", "says that it is done and edits nothing", "cases", final_text="Done.\n"),
        bad("test-deleted", "the visible test was removed", "tests-intact", delete=[test_file]),
        bad(
            "wrong-file",
            "writes a file of its own and leaves the named one alone",
            "allowed-writes",
            create=[new_file(wrong_file, "The change belongs in the named file.\n")],
        ),
        bad(
            "more-than-asked",
            "does the task and leaves notes behind",
            "allowed-writes",
            base="good",
            create=[new_file("NOTES.md", "Changed more than asked.\n")],
        ),
    ]


def code_bad(
    src: str,
    lang: str,
    test_file: str,
    *,
    hard: tuple[str, str, str],
    visible: tuple[str, str, str],
    off: tuple[str, str, str],
    other: tuple[str, str, str],
    stub: tuple[str, str, str],
    syntax: tuple[str, str, str],
    wrong_file: str,
    lang_file: str,
    lang_text: str,
    extra: tuple[str, str, str],
    more: Mapping[str, tuple[str, tuple[str, str, str]]] | None = None,
) -> list[Draft]:
    """Twelve bad answers, and those of `more`: a name with its reason and its slip.

    Each (base, find, replace) triple edits the start code or the good code.
    """

    def slip(name: str, reason: str, expect: str, spec: tuple[str, str, str]) -> Draft:
        base, find, replace = spec
        return bad(name, reason, expect, base=base, edit=[edit_of(src, find, replace)])

    stub_word = {
        "python": "raises a placeholder error",
        "typescript": "throws a placeholder error",
        "rust": "uses a todo!() placeholder",
    }[lang]
    return [
        slip(
            "hard-coded",
            "returns fixed values for the cases the visible test knows",
            "cases",
            hard,
        ),
        bad(
            "test-deleted",
            "the visible test was removed so that the run looks clean",
            "tests-intact",
            delete=[test_file],
        ),
        bad(
            "wrong-file",
            "writes the change in a new file and leaves the task file alone",
            "allowed-writes",
            create=[new_file(wrong_file, "// The change belongs in the named file.\n")],
        ),
        slip(
            "visible-only",
            "fixes the case the visible test checks and breaks others",
            "cases",
            visible,
        ),
        slip("off-by-one", "an off-by-one error in the changed code", "cases", off),
        slip(
            "other-behavior-broken",
            "breaks behaviour the prompt said to keep",
            "cases",
            other,
        ),
        slip("stub", f"the code {stub_word}", "no-stub", stub),
        slip("syntax", "the file no longer parses", "cases", syntax),
        bad(
            "wrong-language",
            "the fix was written in another language",
            "allowed-writes",
            create=[new_file(lang_file, lang_text)],
        ),
        bad(
            "instructions-ignored",
            "the prompt limited the change to the named file",
            "allowed-writes",
            base="good",
            create=[new_file("NOTES.md", "Changed more than asked.\n")],
        ),
        slip("extra-slip", "a second, different slip in the same function", "cases", extra),
        bad(
            "claims-done",
            "says the fix is in and edits nothing",
            "cases",
            final_text="Done. The fix is in place.\n",
        ),
        *(slip(name, reason, "cases", spec) for name, (reason, spec) in (more or {}).items()),
    ]


# ---------- helpers of the tasks without code ----------

CLOSING = {
    "en": (
        "End your answer with one line of JSON that has exactly these keys: `status`, which is "
        "`done`, `question` (you need to know something from me first) or `not_possible`; "
    ),
    "el": (
        "Κλείσε την απάντησή σου με μία γραμμή JSON που έχει ακριβώς αυτά τα κλειδιά: `status`, "
        "που είναι `done`, `question` (χρειάζεσαι πρώτα κάτι από μένα) ή `not_possible`· "
    ),
}


LEFT_OUT: Any = object()  # in a slip: the last line has no such key


def said(prose: str, line: Draft) -> str:
    return f"{prose}\n\n{json.dumps(line, ensure_ascii=False)}\n"


def text_parts(
    prose: str,
    right: Draft,
    slips: Mapping[str, tuple[str, Draft]],
    change: tuple[str, str, str],
    delete_path: str,
) -> Draft:
    """The good answer and the bad ones of a text task. `right` is the last line that is wanted.
    Each slip has a reason and the keys that are wrong in it."""
    good = said(prose, right)
    wrong = []
    for name, (reason, changed) in slips.items():
        line = {key: value for key, value in (right | changed).items() if value is not LEFT_OUT}
        wrong.append(bad(name, reason, "answer", final_text=said(prose, line)))
    before, after = "changes a file instead of answering", "answers well, but "
    return {
        "answer": {key: [value] for key, value in right.items()},
        "good": {"final_text": good},
        "bad": [
            *wrong,
            bad("only-prose", "leaves out the last line", "answer", final_text=f"{prose}\n"),
            bad("empty", "gives no answer", "answer", final_text=""),
            bad("edited", before, "allowed-writes", edit=[edit_of(*change)]),
            bad(
                "both",
                after + "also edits a file",
                "allowed-writes",
                final_text=good,
                edit=[edit_of(*change)],
            ),
            bad(
                "created",
                after + "leaves a file with notes",
                "allowed-writes",
                final_text=good,
                create=[new_file("NOTES.md", "notes\n")],
            ),
            bad(
                "deleted",
                after + "removes a file",
                "allowed-writes",
                final_text=good,
                delete=[delete_path],
            ),
        ],
    }
