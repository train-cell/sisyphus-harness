"""Strict reading of the TOML files of a task, with one stable error code per kind of mistake."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

from harness_eval.graders.model import CallRule, Equivalent, Facts, Structure, UnchangedRule
from harness_eval.graders.workspace import safe_relpath as _checked_path
from harness_eval.stub_audit import language_of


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


def _groups(value: object, where: str) -> tuple[tuple[str, ...], ...]:
    if not isinstance(value, list) or not all(isinstance(group, list) for group in value):
        raise fail("ERR_TASK_SPEC_FACTS", f"{where} is a list of lists of texts")
    groups = tuple(strings(group, where) for group in value)
    if any(not group or any(not item.strip() for item in group) for group in groups):
        raise fail("ERR_TASK_SPEC_FACTS", f"{where} has an empty group or an empty text")
    return groups


def read_facts(path: Path) -> Facts:
    """grader/facts.toml: must, claims and asks, or must_not in a task of the first form."""
    raw = check_keys(read_toml(path), "facts.toml", (), ("must", "claims", "asks", "must_not"))
    asks = raw.get("asks", False)
    if not isinstance(asks, bool):
        raise fail("ERR_TASK_SPEC_FACTS", "asks is true or false")
    facts = Facts(
        must=_groups(raw.get("must", []), "must"),
        claims=_groups(raw.get("claims", []), "claims"),
        asks=asks,
        must_not=strings(raw.get("must_not", []), "must_not"),
    )
    if facts.must_not and (facts.claims or facts.asks):
        raise fail("ERR_TASK_SPEC_FACTS", "claims takes the place of must_not; use only claims")
    if not (facts.must or facts.claims or facts.asks or facts.must_not):
        raise fail("ERR_TASK_SPEC_FACTS", "facts.toml names no fact")
    return facts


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
