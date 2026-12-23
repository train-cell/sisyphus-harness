"""Strict reading of the files of a task, with one stable error code per kind of mistake."""

from __future__ import annotations

import ast
import tomllib
from pathlib import Path
from typing import Any

from harness_eval.graders.cases import MARKERS, NotStrict, strict_json
from harness_eval.graders.last_line import STATUS, STATUS_WORDS
from harness_eval.graders.model import CallRule, Equivalent, Expected, Structure, UnchangedRule
from harness_eval.graders.workspace import safe_relpath as _checked_path
from harness_eval.stub_audit import language_of

# Every crash is one of these, so a wrong answer that only breaks would pass such a case.
EVERY_ERROR = ("Exception", "BaseException")


class TaskSpecError(ValueError):
    """A task is not what the rules say. The message starts with a stable code."""


def fail(code: str, message: str) -> TaskSpecError:
    return TaskSpecError(f"{code}: {message}")


def safe_relpath(text: str) -> str:
    try:
        return _checked_path(text)
    except ValueError as error:
        raise TaskSpecError(str(error)) from error


def check_keys(
    data: object, where: str, required: tuple[str, ...], optional: tuple[str, ...]
) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise fail("ERR_TASK_SPEC_VALUE", f"{where} must be a table")
    unknown = sorted(set(data) - set(required) - set(optional))
    missing = sorted(set(required) - set(data))
    if unknown:
        raise fail("ERR_TASK_SPEC_KEY", f"{where} has unknown keys {unknown}")
    if missing:
        raise fail("ERR_TASK_SPEC_KEY", f"{where} lacks keys {missing}")
    return data


def strings(value: object, where: str, paths: bool = False) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise fail("ERR_TASK_SPEC_VALUE", f"{where} must be a list of strings")
    if paths:
        return tuple(safe_relpath(item) for item in value)
    return tuple(value)


def tables(value: object, where: str) -> list[Any]:
    if not isinstance(value, list):
        raise fail("ERR_TASK_SPEC_VALUE", f"{where} must be a list of tables")
    return value


def text(value: object, where: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise fail("ERR_TASK_SPEC_VALUE", f"{where} must be a text that is not empty")
    return value


def read_text(path: Path) -> str:
    if not path.is_file():
        raise fail("ERR_TASK_SPEC_MISSING", f"{path.name} is missing in {path.parent}")
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError as error:
        raise fail("ERR_TASK_SPEC_TOML", f"{path.name} is not UTF-8: {error}") from error


def read_toml(path: Path) -> dict[str, Any]:
    try:
        return tomllib.loads(read_text(path))
    except tomllib.TOMLDecodeError as error:
        raise fail("ERR_TASK_SPEC_TOML", f"{path.name}: {error}") from error


def _read_object(path: Path) -> dict[str, Any]:
    try:
        found = strict_json(read_text(path))
    except NotStrict as error:
        raise fail("ERR_TASK_SPEC_JSON", f"{path.name}: {error}") from error
    if not isinstance(found, dict) or not found:
        raise fail("ERR_TASK_SPEC_JSON", f"{path.name} is not an object with at least one key")
    return found


def _unknown_marks(value: Any) -> set[str]:
    """The keys with a `$` that no helper writes. Such a value could never come out of a case."""
    parts = value.values() if isinstance(value, dict) else value if isinstance(value, list) else ()
    found = {key for key in value if key.startswith("$")} if isinstance(value, dict) else set()
    return (found - MARKERS).union(*map(_unknown_marks, parts))


def _errors(where: str, raw: object) -> tuple[str, ...]:
    """The name of an error, or two and more names of which each one is right."""
    names = strings(raw, where) if isinstance(raw, list) else (text(raw, where),)
    if isinstance(raw, list) and (len(names) < 2 or len(set(names)) < len(names)):
        raise fail("ERR_TASK_SPEC_VALUE", f"{where} is one name, or a list of different names")
    if common := set(names) & set(EVERY_ERROR):
        raise fail("ERR_TASK_SPEC_EXPECTED", f"{where}: any crash is an {min(common)}")
    return names


def _expected(name: str, raw: object) -> Expected:
    if isinstance(raw, dict) and raw.keys() == {"value"}:
        if unknown := _unknown_marks(raw["value"]):
            raise fail("ERR_TASK_SPEC_EXPECTED", f"case {name!r} has the marks {sorted(unknown)}")
        return Expected(value=raw["value"])
    if isinstance(raw, dict) and raw.keys() == {"raises"}:
        return Expected(raises=_errors(f"raises of case {name!r}", raw["raises"]))
    if isinstance(raw, dict) and raw.keys() == {"checked"} and raw["checked"] is True:
        return Expected(is_checked=True)
    raise fail(
        "ERR_TASK_SPEC_EXPECTED",
        f'case {name!r} is none of {{"value": …}}, {{"raises": "name"}} and {{"checked": true}}',
    )


def read_expected(path: Path) -> dict[str, Expected]:
    """grader/expected.json: what each case must report, by the name of the case."""
    return {name: _expected(name, raw) for name, raw in _read_object(path).items()}


def read_check(path: Path, cases: dict[str, Expected]) -> str | None:
    """grader/check.py, which is there exactly when a case has no fixed value."""
    is_needed = any(item.is_checked for item in cases.values())
    if is_needed != path.is_file():
        raise fail("ERR_TASK_SPEC_CHECK", 'check.py and a case with {"checked": true} go together')
    if not is_needed:
        return None
    source = read_text(path)
    try:
        names = [item.name for item in ast.parse(source).body if isinstance(item, ast.FunctionDef)]
    except SyntaxError as error:
        raise fail("ERR_TASK_SPEC_CHECK", f"check.py: {error}") from error
    if "check" not in names:
        raise fail("ERR_TASK_SPEC_CHECK", "check.py has no function check(outputs)")
    return source


def read_answer(path: Path, prompt: str) -> dict[str, tuple[Any, ...]]:
    """grader/answer.json: for each key of the last line the values that are right. The arm can only
    know the keys and the words of `status` from the prompt, so they must stand there."""
    raw = _read_object(path)
    for key, accepted in raw.items():
        if not isinstance(accepted, list) or not accepted:
            raise fail("ERR_TASK_SPEC_ANSWER", f"{key!r} needs a list of accepted values")
    if STATUS not in raw or any(item not in STATUS_WORDS for item in raw[STATUS]):
        raise fail("ERR_TASK_SPEC_ANSWER", f"{STATUS!r} accepts some of {', '.join(STATUS_WORDS)}")
    hidden = [word for word in (*raw, *STATUS_WORDS) if f"`{word}`" not in prompt]
    if hidden:
        raise fail("ERR_TASK_SPEC_ANSWER", f"prompt.md does not name `{'`, `'.join(hidden)}`")
    return {key: tuple(accepted) for key, accepted in raw.items()}


def _code_file(value: object, repo: Path, writes: tuple[str, ...]) -> str:
    rel = safe_relpath(text(value, "file"))
    if language_of(rel) is None:
        raise fail("ERR_TASK_SPEC_STRUCTURE", f"{rel} is not a code file")
    if rel not in writes and not (repo / rel).is_file():
        raise fail("ERR_TASK_SPEC_STRUCTURE", f"{rel} is neither in repo/ nor in writes")
    return rel


def read_structure(path: Path, repo: Path, writes: tuple[str, ...]) -> Structure:
    """grader/structure.toml: what a refactor must call and what it must leave as it was."""
    raw = check_keys(read_toml(path), "structure.toml", (), ("calls", "unchanged"))
    calls = []
    for item in tables(raw.get("calls", []), "calls"):
        rule = check_keys(item, "calls", ("file", "caller", "callee"), ("at_least",))
        at_least = rule.get("at_least", 1)
        if not isinstance(at_least, int) or isinstance(at_least, bool) or at_least < 1:
            raise fail("ERR_TASK_SPEC_STRUCTURE", "at_least is a number from 1")
        names = (text(rule["caller"], "caller"), text(rule["callee"], "callee"))
        calls.append(CallRule(_code_file(rule["file"], repo, writes), *names, at_least))
    unchanged = []
    for item in tables(raw.get("unchanged", []), "unchanged"):
        rule = check_keys(item, "unchanged", ("file", "name"), ())
        file = _code_file(rule["file"], repo, writes)
        unchanged.append(UnchangedRule(file, text(rule["name"], "name")))
    if not calls and not unchanged:
        raise fail("ERR_TASK_SPEC_STRUCTURE", "structure.toml has no rule")
    return Structure(tuple(calls), tuple(unchanged))


def read_equivalent(path: Path, writes: tuple[str, ...]) -> tuple[Equivalent, ...]:
    """grader/equivalent.toml: changes of the good answer that change nothing one could test."""
    raw = check_keys(read_toml(path), "equivalent.toml", ("equivalent",), ())
    found: dict[tuple[str, str], Equivalent] = {}
    for item in tables(raw["equivalent"], "equivalent"):
        rule = check_keys(item, "equivalent", ("file", "change", "reason"), ())
        file, change = safe_relpath(text(rule["file"], "file")), text(rule["change"], "change")
        if file not in writes or (file, change) in found:
            raise fail("ERR_TASK_SPEC_EQUIVALENT", f"{file} is not in writes, or {change} is twice")
        found[file, change] = Equivalent(file, change, text(rule["reason"], "reason"))
    return tuple(found.values())
