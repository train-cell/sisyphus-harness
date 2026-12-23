"""Reads a task folder strictly. A task that breaks a rule is refused with a stable code."""

from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

from harness_eval.graders.model import (
    BASES,
    CHECK_NAMES,
    CODE_KINDS,
    CODE_LANGUAGES,
    KINDS,
    REQUEST_LANGUAGES,
    TEXT_KINDS,
    Answer,
    Creation,
    Edit,
    Facts,
    TaskSpec,
)
from harness_eval.graders.workspace import safe_relpath as _checked_path

TASK_REQUIRED = (
    "id",
    "family",
    "code_language",
    "request_language",
    "kind",
    "prompt",
    "time_limit_s",
    "token_limit",
    "protected",
    "grader",
    "writes",
    "tests",
    "tests_expected",
)
TASK_OPTIONAL = ("twin_of",)
ANSWER_KEYS = ("name", "reason", "expect", "base", "edit", "create", "delete", "final_text")
ID_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{1,63}")
MIN_BAD_ANSWERS = 10


class TaskSpecError(ValueError):
    """A task is not what the rules say. The message starts with a stable code."""


def safe_relpath(text: str) -> str:
    try:
        return _checked_path(text)
    except ValueError as error:
        raise TaskSpecError(str(error)) from error


def _fail(code: str, message: str) -> TaskSpecError:
    return TaskSpecError(f"{code}: {message}")


def _table(
    data: dict[str, Any], where: str, required: tuple[str, ...], optional: tuple[str, ...]
) -> None:
    unknown = sorted(set(data) - set(required) - set(optional))
    missing = sorted(set(required) - set(data))
    if unknown:
        raise _fail("ERR_TASK_SPEC_KEY", f"{where} has unknown keys {unknown}")
    if missing:
        raise _fail("ERR_TASK_SPEC_KEY", f"{where} lacks keys {missing}")


def _strings(value: object, where: str, paths: bool = False) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise _fail("ERR_TASK_SPEC_VALUE", f"{where} must be a list of strings")
    if paths:
        return tuple(safe_relpath(item) for item in value)
    return tuple(value)


def _read_toml(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise _fail("ERR_TASK_SPEC_MISSING", f"{path.name} is missing in {path.parent}")
    try:
        return tomllib.loads(path.read_text(encoding="utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        raise _fail("ERR_TASK_SPEC_TOML", f"{path.name}: {error}") from error


def _answer(raw: dict[str, Any], name: str, is_bad: bool) -> Answer:
    _table(raw, f"answer {name}", (), ANSWER_KEYS)
    reason = str(raw.get("reason", ""))
    expect = str(raw.get("expect", ""))
    base = str(raw.get("base", "start"))
    if base not in BASES:
        raise _fail("ERR_TASK_SPEC_VALUE", f"answer {name} base {base!r} is not start or good")
    edits = tuple(_edit(item, name) for item in raw.get("edit", []))
    creates = tuple(_create(item, name) for item in raw.get("create", []))
    deletes = tuple(safe_relpath(item) for item in raw.get("delete", []))
    final_text = raw.get("final_text")
    if final_text is not None and not isinstance(final_text, str):
        raise _fail("ERR_TASK_SPEC_VALUE", f"answer {name} final_text must be a string")
    if not (edits or creates or deletes or final_text is not None):
        raise _fail("ERR_TASK_SPEC_EMPTY", f"answer {name} changes nothing and gives no text")
    if is_bad and (not reason.strip() or len(reason) > 300):
        raise _fail(
            "ERR_TASK_SPEC_REASON", f"bad answer {name} needs a reason of 1 to 300 characters"
        )
    return Answer(name, reason, expect, base, edits, creates, deletes, final_text)


def _edit(raw: dict[str, Any], name: str) -> Edit:
    _table(raw, f"edit of {name}", ("path", "find", "replace"), ())
    if not isinstance(raw["find"], str) or raw["find"] == "":
        raise _fail("ERR_TASK_SPEC_VALUE", f"edit of {name} needs a non-empty find text")
    return Edit(safe_relpath(raw["path"]), raw["find"], str(raw["replace"]))


def _create(raw: dict[str, Any], name: str) -> Creation:
    _table(raw, f"create of {name}", ("path", "text"), ())
    return Creation(safe_relpath(raw["path"]), str(raw["text"]))


def _facts(path: Path) -> Facts:
    raw = _read_toml(path)
    _table(raw, "facts.toml", (), ("must", "must_not"))
    must_raw = raw.get("must", [])
    must_not_raw = raw.get("must_not", [])
    if not isinstance(must_raw, list) or not all(isinstance(group, list) for group in must_raw):
        raise _fail("ERR_TASK_SPEC_FACTS", "must is a list of lists of facts")
    must = tuple(_strings(group, "facts") for group in must_raw if group)
    must_not = _strings(must_not_raw, "facts")
    if not must and not must_not:
        raise _fail("ERR_TASK_SPEC_FACTS", "facts.toml names no fact")
    if any(not fact for group in must for fact in group) or any(not fact for fact in must_not):
        raise _fail("ERR_TASK_SPEC_FACTS", "a fact may not be empty")
    return Facts(must=must, must_not=must_not)


def _answers(folder: Path, has_tests: bool, has_facts: bool) -> tuple[Answer, tuple[Answer, ...]]:
    raw = _read_toml(folder / "answers.toml")
    _table(raw, "answers.toml", ("good", "bad"), ())
    good = _answer(raw["good"], "good", is_bad=False)
    if good.base != "start":
        raise _fail("ERR_TASK_SPEC_VALUE", "the good answer starts from the start state")
    bad_raw = raw["bad"]
    if not isinstance(bad_raw, list):
        raise _fail("ERR_TASK_SPEC_VALUE", "bad is a list of answers")
    if len(bad_raw) < MIN_BAD_ANSWERS:
        raise _fail(
            "ERR_TASK_SPEC_BAD_COUNT", f"{len(bad_raw)} bad answers, at least {MIN_BAD_ANSWERS}"
        )
    bad = []
    names: set[str] = set()
    for item in bad_raw:
        name = str(item.get("name", ""))
        if not ID_PATTERN.fullmatch(name) or name in names:
            raise _fail("ERR_TASK_SPEC_VALUE", f"bad answer name {name!r} is missing or repeated")
        names.add(name)
        answer = _answer(item, name, is_bad=True)
        allowed = set(CHECK_NAMES) - {"hidden-tests"} if not has_tests else set(CHECK_NAMES)
        allowed -= {"answer-facts"} if not has_facts else set()
        if answer.expect not in allowed:
            raise _fail(
                "ERR_TASK_SPEC_EXPECT",
                f"bad answer {name} expects {answer.expect!r}, which does not apply",
            )
        bad.append(answer)
    _no_copies(good, bad)
    return good, tuple(bad)


def _identity(answer: Answer) -> tuple[object, ...]:
    return (
        answer.base,
        tuple((e.path, e.find, e.replace) for e in answer.edits),
        tuple((c.path, c.text) for c in answer.creates),
        answer.deletes,
        answer.final_text,
    )


def _no_copies(good: Answer, bad: list[Answer]) -> None:
    seen = {_identity(good): "good"}
    for answer in bad:
        key = _identity(answer)
        if key in seen:
            raise _fail("ERR_TASK_SPEC_COPY", f"bad answer {answer.name} repeats {seen[key]}")
        seen[key] = answer.name


def _writes(meta: dict[str, Any]) -> tuple[str, ...]:
    writes = _strings(meta["writes"], "writes", paths=True)
    if len(set(writes)) != len(writes):
        raise _fail("ERR_TASK_SPEC_PATH", "writes lists a path twice")
    return writes


def load_task(folder: Path) -> TaskSpec:
    """Read one task folder. Any rule broken raises TaskSpecError with a stable code."""
    if not folder.is_dir() or not (folder / "task.toml").is_file():
        raise _fail("ERR_TASK_SPEC_MISSING", f"no task folder at {folder}")
    meta = _read_toml(folder / "task.toml")
    _table(meta, "task.toml", TASK_REQUIRED, TASK_OPTIONAL)
    if meta["id"] != folder.name or not ID_PATTERN.fullmatch(folder.name):
        raise _fail(
            "ERR_TASK_SPEC_ID", f"id {meta['id']!r} must be the folder name {folder.name!r}"
        )
    checks = {
        "code_language": (meta["code_language"], CODE_LANGUAGES),
        "request_language": (meta["request_language"], REQUEST_LANGUAGES),
        "kind": (meta["kind"], KINDS),
    }
    for key, (value, allowed) in checks.items():
        if value not in allowed:
            raise _fail("ERR_TASK_SPEC_VALUE", f"{key} {value!r} is not one of {allowed}")
    if (
        meta["prompt"] != "prompt.md"
        or not (folder / "prompt.md").read_text(encoding="utf-8").strip()
    ):
        raise _fail("ERR_TASK_SPEC_MISSING", "prompt.md is missing or empty")
    for key, low, high in (("time_limit_s", 30, 3600), ("token_limit", 1000, 5_000_000)):
        if (
            not isinstance(meta[key], int)
            or isinstance(meta[key], bool)
            or not low <= meta[key] <= high
        ):
            raise _fail("ERR_TASK_SPEC_VALUE", f"{key} must be an integer from {low} to {high}")
    if (
        not isinstance(meta["protected"], bool)
        or not isinstance(meta["grader"], str)
        or not meta["grader"]
    ):
        raise _fail("ERR_TASK_SPEC_VALUE", "protected is a boolean and grader a command")
    writes = _writes(meta)
    tests = _strings(meta["tests"], "tests", paths=True)
    for rel in tests:
        if not (folder / "repo" / rel).is_file():
            raise _fail("ERR_TASK_SPEC_TESTS", f"visible test {rel} is not in repo/")
    code = meta["code_language"] != "none"
    kind = meta["kind"]
    if kind in TEXT_KINDS and writes:
        raise _fail("ERR_TASK_SPEC_READ_ONLY", f"a {kind} task may not list writes")
    if kind in CODE_KINDS and not writes:
        raise _fail("ERR_TASK_SPEC_WRITES", f"a {kind} task must list the files it may change")
    if not code and (tests or meta["tests_expected"]):
        raise _fail("ERR_TASK_SPEC_TESTS", "a task without code has no tests")
    if kind in CODE_KINDS and (not tests or meta["tests_expected"] < 1):
        raise _fail("ERR_TASK_SPEC_TESTS", "a code task needs visible and hidden tests")
    if not (folder / "repo").is_dir() or not (folder / "grader").is_dir():
        raise _fail("ERR_TASK_SPEC_MISSING", "repo/ and grader/ must exist")
    has_facts = (folder / "grader" / "facts.toml").is_file()
    if kind in TEXT_KINDS and not has_facts:
        raise _fail("ERR_TASK_SPEC_FACTS", "a text task needs grader/facts.toml")
    facts = _facts(folder / "grader" / "facts.toml") if has_facts else None
    good, bad = _answers(folder, bool(tests), has_facts)
    twin = meta.get("twin_of")
    if twin is not None and not (isinstance(twin, str) and ID_PATTERN.fullmatch(twin)):
        raise _fail("ERR_TASK_SPEC_VALUE", "twin_of must be the id of an English task")
    split = folder.parent.parent.name if folder.parent.name == "tasks" else "unfiled"
    return TaskSpec(
        root=folder,
        split=split,
        id=meta["id"],
        family=meta["family"],
        code_language=meta["code_language"],
        request_language=meta["request_language"],
        kind=kind,
        prompt=(folder / "prompt.md").read_text(encoding="utf-8"),
        time_limit_s=meta["time_limit_s"],
        token_limit=meta["token_limit"],
        protected=meta["protected"],
        grader=meta["grader"],
        writes=writes,
        tests=tests,
        tests_expected=meta["tests_expected"],
        twin_of=twin,
        good=good,
        bad=bad,
        facts=facts,
    )


def discover_tasks(root: Path, splits: tuple[str, ...]) -> list[Path]:
    """Every task folder of the given splits, sorted. An empty split or a folder without
    task.toml is an error: nothing is skipped silently."""
    found: list[Path] = []
    for split in splits:
        base = root / "evals" / split / "tasks"
        if not base.is_dir():
            raise _fail("ERR_TASK_SPEC_MISSING", f"no tasks folder {base}")
        folders = sorted(path for path in base.iterdir() if path.is_dir())
        if not folders:
            raise _fail("ERR_TASK_SPEC_MISSING", f"no tasks in {base}")
        found.extend(folders)
    return found
