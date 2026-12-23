"""Writes a task folder from a plain draft. Used by the authors of the suites and by the generator.

The output is byte-stable: the same draft gives the same files. Text that TOML cannot hold in a
literal string falls back to a basic string, so every answer round-trips through the loader.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness_eval.graders.model import words
from harness_eval.graders.programs import LANGUAGES
from harness_eval.graders.spec import ANSWER, CHECK, EQUIVALENT, EXPECTED, STRUCTURE
from harness_eval.graders.workspace import safe_relpath

DRAFT_KEYS = words(
    "id family code_language request_language kind time_limit_s token_limit protected grader "
    "writes tests twin_of prompt repo cases expected check answer structure equivalent good bad"
)


def _basic(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def toml_string(text: str) -> str:
    """A TOML string for any text: a multi-line literal when safe, else a basic string."""
    if "'''" in text or any(ord(char) < 32 and char not in "\n\t" for char in text):
        return _basic(text)
    return "'''\n" + text + "'''"


def _array(items: list[str]) -> str:
    return "[" + ", ".join(_basic(item) for item in items) + "]"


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
        "# Answers of this task. No arm may read this file: it gets only repo/ and the prompt.",
        "",
    ]
    _answer_block(lines, draft.get("good", {}), bad=False)
    for item in draft["bad"]:
        _answer_block(lines, item, bad=True)
    return "\n".join(lines)


def _json_text(data: dict[str, Any]) -> str:
    """An object with one key per line, so that a person can compare two of them."""
    lines = [f"  {_basic(key)}: {_basic(value)}" for key, value in data.items()]
    return "{\n" + ",\n".join(lines) + "\n}\n"


def _grader_files(draft: dict[str, Any]) -> dict[str, str]:
    found = {}
    if draft.get("cases") is not None:
        found[LANGUAGES[draft["code_language"]].case_file] = str(draft["cases"])
    for key, name in (("expected", EXPECTED), ("answer", ANSWER)):
        if draft.get(key) is not None:
            found[name] = _json_text(draft[key])
    for key, name in (("check", CHECK), ("structure", STRUCTURE), ("equivalent", EQUIVALENT)):
        if draft.get(key) is not None:
            found[name] = str(draft[key])
    return found


def _task_text(draft: dict[str, Any]) -> str:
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
    if unknown := sorted(set(draft) - DRAFT_KEYS):
        raise ValueError(f"ERR_TASK_DRAFT: unknown keys {', '.join(unknown)}")
    _write(folder, {"task.toml": _task_text(draft), "prompt.md": draft["prompt"]})
    _write(folder / "repo", dict(draft["repo"]))
    (folder / "grader").mkdir()
    _write(folder / "grader", _grader_files(draft))
    (folder / "answers.toml").write_text(_answers_text(draft), encoding="utf-8")
