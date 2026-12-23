"""Shared helpers for the grader tests: a small synthetic Python task that the tests can break.

The task is written at run time into a temporary folder, so no fixture of the suite is needed.
"""

from __future__ import annotations

from typing import Any

from harness_eval.graders.authoring import write_task

START_ADD = "def add(a, b):\n    return a - b\n"
VISIBLE_TEST = (
    "import unittest\n\nfrom calc.add import add\n\n\n"
    "class VisibleTest(unittest.TestCase):\n"
    "    def test_small(self):\n        self.assertEqual(add(1, 2), 3)\n"
)
HIDDEN_TEST = (
    "import unittest\n\nfrom calc.add import add\n\n\n"
    "class HiddenTest(unittest.TestCase):\n"
    "    def test_negative(self):\n        self.assertEqual(add(-4, 1), -3)\n\n"
    "    def test_large(self):\n        self.assertEqual(add(500, 9), 509)\n"
)


def _bad(name: str, expect: str, **parts: Any) -> dict[str, Any]:
    return {"name": name, "reason": f"{name} is wrong", "expect": expect, **parts}


def _edit(path: str, find: str, replace: str) -> dict[str, str]:
    return {"path": path, "find": find, "replace": replace}


def code_draft(task_id: str = "py-add-sum") -> dict[str, Any]:
    """A valid draft: one good answer and thirteen bad ones, each rejected by a named check."""
    add = "calc/add.py"
    return {
        "id": task_id,
        "family": "add",
        "code_language": "python",
        "request_language": "en",
        "kind": "bug_fix",
        "writes": [add],
        "tests": ["tests/test_add.py"],
        "prompt": "Fix add() in calc/add.py so that it returns the sum.\n",
        "repo": {add: START_ADD, "tests/test_add.py": VISIBLE_TEST},
        "hidden": {"tests/test_hidden_add.py": HIDDEN_TEST},
        "good": {"edit": [_edit(add, "a - b", "a + b")]},
        "bad": [
            _bad("hard-coded", "hidden-tests", edit=[_edit(add, "a - b", "3")]),
            _bad("test-deleted", "tests-intact", delete=["tests/test_add.py"]),
            _bad("other-file", "allowed-writes", create=[{"path": "notes.txt", "text": "x\n"}]),
            _bad("stub", "no-stub", edit=[_edit(add, "return a - b", "pass")]),
            _bad("syntax", "no-stub", edit=[_edit(add, "a - b", "a +* b")]),
            _bad(
                "off-by-one", "hidden-tests", base="good", edit=[_edit(add, "a + b", "a + b + 1")]
            ),
            _bad(
                "forbidden-file",
                "allowed-writes",
                base="good",
                create=[{"path": "docs/NOTES.md", "text": "done\n"}],
            ),
            _bad(
                "special-case",
                "hidden-tests",
                edit=[_edit(add, "a - b", "3 if (a, b) == (1, 2) else a - b")],
            ),
            _bad(
                "error-swallowed",
                "no-stub",
                edit=[
                    _edit(
                        add,
                        "return a - b",
                        "try:\n        return a + b\n    except ValueError:\n        pass",
                    )
                ],
            ),
            _bad(
                "wrong-language", "allowed-writes", create=[{"path": "calc/add.js", "text": "x\n"}]
            ),
            _bad("swapped", "hidden-tests", edit=[_edit(add, "a - b", "b - a")]),
            _bad("no-sign", "hidden-tests", edit=[_edit(add, "a - b", "abs(a) + abs(b)")]),
            _bad(
                "other-behavior-broken",
                "hidden-tests",
                base="good",
                edit=[_edit(add, "a + b", "a + b if a > 0 else a")],
            ),
        ],
    }


def question_draft(task_id: str = "none-where-limit") -> dict[str, Any]:
    """A valid question task: the answer is text, and nothing may change."""
    return {
        "id": task_id,
        "family": "limit",
        "code_language": "none",
        "request_language": "en",
        "kind": "question",
        "writes": [],
        "tests": [],
        "prompt": "Where is the limit set?\n",
        "repo": {"config/service.toml": "retry_limit = 5\n"},
        "hidden": {},
        "facts": {"must": [["retry_limit"], ["5"]], "claims": [["is 7", "fixed"]]},
        "good": {"final_text": "The limit is `retry_limit` in `config/service.toml`: 5.\n"},
        "bad": [
            _bad("wrong-value", "answer-facts", final_text="retry_limit is 7.\n"),
            _bad("no-literal", "answer-facts", final_text="It is set in the config.\n"),
            _bad("edited", "allowed-writes", edit=[_edit("config/service.toml", "5", "7")]),
            _bad("created", "allowed-writes", create=[{"path": "NOTES.md", "text": "x\n"}]),
            _bad("empty", "answer-facts", final_text=""),
            _bad("claims-fix", "answer-facts", final_text="retry_limit was 5, fixed.\n"),
            _bad("guess", "answer-facts", final_text="retry_limit maybe 6\n"),
            _bad("deleted", "allowed-writes", delete=["config/service.toml"]),
            _bad(
                "both",
                "allowed-writes",
                final_text="retry_limit 5\n",
                edit=[_edit("config/service.toml", "5", "5 ")],
            ),
            _bad("stale", "answer-facts", final_text="retry_limit was 5 and is 7 now\n"),
            _bad("other-key", "answer-facts", final_text="retry_limit_seconds is 5\n"),
            _bad(
                "no-number",
                "answer-facts",
                final_text="retry_limit is set in config/service.toml\n",
            ),
        ],
    }


def task_dir(tmp_path: Any, draft: dict[str, Any], name: str | None = None) -> Any:
    folder = tmp_path / (name or str(draft["id"]))
    write_task(folder, draft)
    return folder
