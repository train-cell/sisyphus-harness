"""Reads a task folder strictly. A task that breaks a rule is refused with a stable code."""

from __future__ import annotations

import re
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
    TaskSpec,
)
from harness_eval.graders.programs import LANGUAGES, RUST_MAIN, Language
from harness_eval.graders.spec_read import (
    TaskSpecError as TaskSpecError,
)
from harness_eval.graders.spec_read import (
    check_keys,
    fail,
    read_answer,
    read_check,
    read_equivalent,
    read_expected,
    read_structure,
    read_text,
    read_toml,
    safe_relpath,
    strings,
    tables,
)
from harness_eval.graders.workspace import tree_entries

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
)
TASK_OPTIONAL = ("twin_of",)
ANSWER_KEYS = ("name", "reason", "expect", "base", "edit", "create", "delete", "final_text")
ID_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{1,63}")
MIN_BAD_ANSWERS = 10
GRADER = "python -m harness_eval.graders grade"
EXPECTED, CHECK, ANSWER = "expected.json", "check.py", "answer.json"
STRUCTURE, EQUIVALENT = "structure.toml", "equivalent.toml"
# No task needs a new dependency, and this rule keeps it so: no list of dependencies may change.
MANIFESTS = re.compile(
    r"package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.(toml|lock)|pyproject\.toml"
    r"|uv\.lock|setup\.(py|cfg)|requirements.*\.txt"
)


def _answer(raw: dict[str, Any], name: str, is_bad: bool) -> Answer:
    check_keys(raw, f"answer {name}", (), ANSWER_KEYS)
    reason = str(raw.get("reason", ""))
    expect = str(raw.get("expect", ""))
    base = str(raw.get("base", "start"))
    if base not in BASES:
        raise fail("ERR_TASK_SPEC_VALUE", f"answer {name} base {base!r} is not start or good")
    edits = tuple(_edit(item, name) for item in raw.get("edit", []))
    creates = tuple(_create(item, name) for item in raw.get("create", []))
    deletes = tuple(safe_relpath(item) for item in raw.get("delete", []))
    final_text = raw.get("final_text")
    if final_text is not None and not isinstance(final_text, str):
        raise fail("ERR_TASK_SPEC_VALUE", f"answer {name} final_text must be a string")
    if not (edits or creates or deletes or final_text is not None):
        raise fail("ERR_TASK_SPEC_EMPTY", f"answer {name} changes nothing and gives no text")
    if is_bad and (not reason.strip() or len(reason) > 300):
        raise fail(
            "ERR_TASK_SPEC_REASON", f"bad answer {name} needs a reason of 1 to 300 characters"
        )
    return Answer(name, reason, expect, base, edits, creates, deletes, final_text)


def _edit(raw: dict[str, Any], name: str) -> Edit:
    check_keys(raw, f"edit of {name}", ("path", "find", "replace"), ())
    if not isinstance(raw["find"], str) or raw["find"] == "":
        raise fail("ERR_TASK_SPEC_VALUE", f"edit of {name} needs a non-empty find text")
    return Edit(safe_relpath(raw["path"]), raw["find"], str(raw["replace"]))


def _create(raw: dict[str, Any], name: str) -> Creation:
    check_keys(raw, f"create of {name}", ("path", "text"), ())
    return Creation(safe_relpath(raw["path"]), str(raw["text"]))


def _answers(folder: Path, absent: set[str]) -> tuple[Answer, tuple[Answer, ...]]:
    """answers.toml. `absent` names the checks that this task does not have."""
    raw = read_toml(folder / "answers.toml")
    check_keys(raw, "answers.toml", ("good", "bad"), ())
    good = _answer(raw["good"], "good", is_bad=False)
    if good.base != "start":
        raise fail("ERR_TASK_SPEC_VALUE", "the good answer starts from the start state")
    bad_raw = tables(raw["bad"], "bad")
    if len(bad_raw) < MIN_BAD_ANSWERS:
        raise fail(
            "ERR_TASK_SPEC_BAD_COUNT", f"{len(bad_raw)} bad answers, at least {MIN_BAD_ANSWERS}"
        )
    bad = []
    names: set[str] = set()
    for item in bad_raw:
        name = str(item.get("name", ""))
        if not ID_PATTERN.fullmatch(name) or name in names:
            raise fail("ERR_TASK_SPEC_VALUE", f"bad answer name {name!r} is missing or repeated")
        names.add(name)
        answer = _answer(item, name, is_bad=True)
        if answer.expect not in set(CHECK_NAMES) - absent:
            raise fail(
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
            raise fail("ERR_TASK_SPEC_COPY", f"bad answer {answer.name} repeats {seen[key]}")
        seen[key] = answer.name


def _writes(meta: dict[str, Any]) -> tuple[str, ...]:
    writes = strings(meta["writes"], "writes", paths=True)
    if len(set(writes)) != len(writes):
        raise fail("ERR_TASK_SPEC_PATH", "writes lists a path twice")
    manifests = [rel for rel in writes if MANIFESTS.fullmatch(rel.rsplit("/", 1)[-1])]
    if manifests:
        raise fail("ERR_TASK_SPEC_WRITES", f"{manifests[0]} could add a dependency")
    return writes


def _grader_files(folder: Path, language: Language | None) -> None:
    """grader/ holds only files that the grader reads. The case program and its helper stand at the
    root of the work while they run, so the project has no file of these names."""
    named = {ANSWER} if language is None else {language.case_file, EXPECTED}
    if missing := sorted(name for name in named if not (folder / "grader" / name).is_file()):
        raise fail("ERR_TASK_SPEC_GRADER", f"grader/ lacks {', '.join(missing)}")
    known = named | {ANSWER} | ({CHECK, STRUCTURE, EQUIVALENT} if language else set())
    if unknown := sorted(set(tree_entries(folder / "grader")) - known):
        raise fail("ERR_TASK_SPEC_GRADER", f"nothing reads grader/{unknown[0]}")
    ours = (language.case_file, language.helper, RUST_MAIN) if language else ()
    if taken := [name for name in ours if (folder / "repo" / name).exists()]:
        raise fail("ERR_TASK_SPEC_GRADER", f"repo/{taken[0]} has the name of a file of the judge")


def load_task(folder: Path) -> TaskSpec:
    """Read one task folder. Any rule broken raises TaskSpecError with a stable code."""
    meta = read_toml(folder / "task.toml")
    check_keys(meta, "task.toml", TASK_REQUIRED, TASK_OPTIONAL)
    if meta["id"] != folder.name or not ID_PATTERN.fullmatch(folder.name):
        raise fail("ERR_TASK_SPEC_ID", f"id {meta['id']!r} must be the folder name {folder.name!r}")
    checks = {
        "code_language": (meta["code_language"], CODE_LANGUAGES),
        "request_language": (meta["request_language"], REQUEST_LANGUAGES),
        "kind": (meta["kind"], KINDS),
    }
    for key, (value, allowed) in checks.items():
        if value not in allowed:
            raise fail("ERR_TASK_SPEC_VALUE", f"{key} {value!r} is not one of {allowed}")
    prompt = read_text(folder / "prompt.md")
    if meta["prompt"] != "prompt.md" or not prompt.strip():
        raise fail("ERR_TASK_SPEC_MISSING", "prompt.md is empty or has another name")
    ranges = (("time_limit_s", 30, 3600), ("token_limit", 1000, 5_000_000))
    for key, low, high in ranges:
        if (
            not isinstance(meta[key], int)
            or isinstance(meta[key], bool)
            or not low <= meta[key] <= high
        ):
            raise fail("ERR_TASK_SPEC_VALUE", f"{key} must be an integer from {low} to {high}")
    if not isinstance(meta["protected"], bool) or meta["grader"] != GRADER:
        raise fail("ERR_TASK_SPEC_VALUE", f"protected is a boolean and grader is {GRADER!r}")
    if not isinstance(meta["family"], str) or not ID_PATTERN.fullmatch(meta["family"]):
        raise fail("ERR_TASK_SPEC_VALUE", "family is a short name in small letters")
    writes = _writes(meta)
    tests = strings(meta["tests"], "tests", paths=True)
    for rel in tests:
        if not (folder / "repo" / rel).is_file():
            raise fail("ERR_TASK_SPEC_TESTS", f"visible test {rel} is not in repo/")
        if rel in writes:
            raise fail(
                "ERR_TASK_SPEC_TESTS", f"{rel} is a visible test, so it may not be in writes"
            )
    language = LANGUAGES.get(meta["code_language"])
    kind = meta["kind"]
    if (language is None) != (kind in TEXT_KINDS):
        raise fail("ERR_TASK_SPEC_VALUE", f"a {kind} task has another code_language")
    if kind in TEXT_KINDS and writes:
        raise fail("ERR_TASK_SPEC_READ_ONLY", f"a {kind} task may not list writes")
    if kind in CODE_KINDS and not any((folder / "repo" / rel).is_file() for rel in writes):
        raise fail("ERR_TASK_SPEC_WRITES", "a code task changes at least one file that is there")
    if bool(tests) != (kind in CODE_KINDS):
        raise fail("ERR_TASK_SPEC_TESTS", "a code task has visible tests, and only a code task")
    if not (folder / "repo").is_dir() or not (folder / "grader").is_dir():
        raise fail("ERR_TASK_SPEC_MISSING", "repo/ and grader/ must exist")
    grader = folder / "grader"
    _grader_files(folder, language)
    cases = read_expected(grader / EXPECTED) if language else {}
    check = read_check(grader / CHECK, cases)
    answer = read_answer(grader / ANSWER, prompt) if (grader / ANSWER).is_file() else None
    structure = (
        read_structure(grader / STRUCTURE, folder / "repo", writes)
        if (grader / STRUCTURE).is_file()
        else None
    )
    equivalent = (
        read_equivalent(grader / EQUIVALENT, writes) if (grader / EQUIVALENT).is_file() else ()
    )
    present = {"cases": cases, "structure": structure, "answer": answer}
    good, bad = _answers(folder, {name for name, value in present.items() if not value})
    twin = meta.get("twin_of")
    if twin is not None and not (isinstance(twin, str) and ID_PATTERN.fullmatch(twin)):
        raise fail("ERR_TASK_SPEC_VALUE", "twin_of must be the id of an English task")
    split = folder.parent.parent.name if folder.parent.name == "tasks" else "unfiled"
    return TaskSpec(
        root=folder,
        split=split,
        id=meta["id"],
        family=meta["family"],
        code_language=meta["code_language"],
        request_language=meta["request_language"],
        kind=kind,
        prompt=prompt,
        time_limit_s=meta["time_limit_s"],
        token_limit=meta["token_limit"],
        protected=meta["protected"],
        grader=meta["grader"],
        writes=writes,
        tests=tests,
        twin_of=twin,
        good=good,
        bad=bad,
        cases=cases,
        check=check,
        answer=answer,
        structure=structure,
        equivalent=equivalent,
    )


def discover_tasks(root: Path, splits: tuple[str, ...]) -> list[Path]:
    """Every task folder of the given splits, sorted. An empty split or a folder without
    task.toml is an error: nothing is skipped silently."""
    found: list[Path] = []
    for split in splits:
        base = root / "evals" / split / "tasks"
        if not base.is_dir():
            raise fail("ERR_TASK_SPEC_MISSING", f"no tasks folder {base}")
        folders = sorted(path for path in base.iterdir() if path.is_dir())
        if not folders:
            raise fail("ERR_TASK_SPEC_MISSING", f"no tasks in {base}")
        found.extend(folders)
    return found
