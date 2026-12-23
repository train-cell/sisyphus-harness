"""Writes a task folder from a plain draft. Used by the authors of the suites and by the generator.

The output is byte-stable: the same draft gives the same files. Text that TOML cannot hold in a
literal string falls back to a basic string, so every answer round-trips through the loader.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness_eval.graders.workspace import safe_relpath

TEST_PATTERNS = {
    ".py": re.compile(r"^\s*def test_\w+\(", re.MULTILINE),
    ".ts": re.compile(r"^test\(", re.MULTILINE),
    ".rs": re.compile(r"^#\[test\]", re.MULTILINE),
}


def _basic(text: str) -> str:
    return json.dumps(text, ensure_ascii=False)


def toml_string(text: str) -> str:
    """A TOML string for any text: a multi-line literal when safe, else a basic string."""
    unsafe = "'''" in text or text.endswith("'") or "\r" in text
    unsafe = unsafe or any(ord(char) < 32 and char not in "\n\t" for char in text)
    if unsafe:
        return _basic(text)
    return "'''\n" + text + "'''"


def _array(items: list[str]) -> str:
    return "[" + ", ".join(_basic(item) for item in items) + "]"


def count_tests(texts: dict[str, str]) -> int:
    """Number of test functions in the given files, by language of each file."""
    total = 0
    for name, text in texts.items():
        for suffix, pattern in TEST_PATTERNS.items():
            if name.endswith(suffix):
                total += len(pattern.findall(text))
    return total


def _answer_block(lines: list[str], data: dict[str, Any], bad: bool) -> None:
    prefix = "bad" if bad else "good"
    lines.append("[[bad]]" if bad else "[good]")
    if bad:
        lines.append(f"name = {_basic(data['name'])}")
        lines.append(f"reason = {_basic(data['reason'])}")
        lines.append(f"expect = {_basic(data['expect'])}")
        lines.append(f"base = {_basic(data.get('base', 'start'))}")
    if data.get("delete"):
        lines.append("delete = " + _array(list(data["delete"])))
    if data.get("final_text") is not None:
        lines.append("final_text = " + toml_string(data["final_text"]))
    lines.append("")
    for edit in data.get("edit", []):
        lines += [
            f"[[{prefix}.edit]]",
            f"path = {_basic(edit['path'])}",
            f"find = {toml_string(edit['find'])}",
            f"replace = {toml_string(edit['replace'])}",
            "",
        ]
    for creation in data.get("create", []):
        lines += [
            f"[[{prefix}.create]]",
            f"path = {_basic(creation['path'])}",
            f"text = {toml_string(creation['text'])}",
            "",
        ]


def _answers_text(draft: dict[str, Any]) -> str:
    lines = [
        "# Answers of this task. No arm may read this file: M0.4 copies only repo/ and prompt.md.",
        "",
    ]
    _answer_block(lines, draft.get("good", {}), bad=False)
    for item in draft["bad"]:
        _answer_block(lines, item, bad=True)
    return "\n".join(lines)


def _facts_text(facts: dict[str, Any]) -> str:
    lines = []
    if facts.get("must"):
        lines.append("must = [" + ", ".join(_array(list(group)) for group in facts["must"]) + "]")
    if facts.get("claims"):
        lines.append(
            "claims = [" + ", ".join(_array(list(group)) for group in facts["claims"]) + "]"
        )
    if facts.get("asks"):
        lines.append("asks = true")
    if facts.get("must_not"):
        lines.append("must_not = " + _array(list(facts["must_not"])))
    return "\n".join(lines) + "\n"


def _task_text(draft: dict[str, Any], tests_expected: int) -> str:
    lines = [
        f"id = {_basic(draft['id'])}",
        f"family = {_basic(draft['family'])}",
        f"code_language = {_basic(draft['code_language'])}",
        f"request_language = {_basic(draft['request_language'])}",
        f"kind = {_basic(draft['kind'])}",
        'prompt = "prompt.md"',
        f"time_limit_s = {int(draft.get('time_limit_s', 600))}",
        f"token_limit = {int(draft.get('token_limit', 200000))}",
        f"protected = {'true' if draft.get('protected', False) else 'false'}",
        f"grader = {_basic(draft.get('grader', 'python -m harness_eval.graders grade'))}",
        f"writes = {_array(list(draft['writes']))}",
        f"tests = {_array(list(draft['tests']))}",
        f"tests_expected = {tests_expected}",
    ]
    if draft.get("twin_of"):
        lines.append(f"twin_of = {_basic(draft['twin_of'])}")
    return "\n".join(lines) + "\n"


def _write(root: Path, files: dict[str, str]) -> None:
    for rel, text in files.items():
        target = root / safe_relpath(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")


def write_task(folder: Path, draft: dict[str, Any]) -> None:
    """Write the task folder. An existing folder is never overwritten."""
    if folder.exists():
        raise FileExistsError(f"ERR_TASK_EXISTS: {folder} already exists")
    repo: dict[str, str] = dict(draft["repo"])
    hidden: dict[str, str] = dict(draft.get("hidden", {}))
    visible_tests = {rel: repo[rel] for rel in draft["tests"] if rel in repo}
    expected = draft.get("tests_expected")
    if expected is None:
        expected = count_tests({**visible_tests, **hidden})
    folder.mkdir(parents=True)
    _write(folder, {"task.toml": _task_text(draft, int(expected)), "prompt.md": draft["prompt"]})
    _write(folder / "repo", repo)
    grader = dict(hidden)
    if draft.get("facts") is not None:
        grader["facts.toml"] = _facts_text(draft["facts"])
    if draft.get("structure") is not None:
        grader["structure.toml"] = str(draft["structure"])
    (folder / "grader").mkdir()
    _write(folder / "grader", grader)
    (folder / "answers.toml").write_text(_answers_text(draft), encoding="utf-8")
