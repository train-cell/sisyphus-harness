"""Runs test files of the repository behind the closed wall, and says of every test how it went.

A test that fails can have found something, or it can be broken itself: a wrong import, a mistake
in its own text. Only the first one shows a weakness. So a failure of an assertion has a name of its
own.

What a test program says comes through a pipe that no other program has (`talk.py`), and it counts
only as a whole: the report, the exit code and the names in it have to agree.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Collection, Iterable
from dataclasses import replace
from pathlib import Path
from typing import Any, Final

from harness_eval.core.closed import CLOSED, cause_in
from harness_eval.core.errors import CoreError
from harness_eval.core.room import is_elsewhere
from harness_eval.core.talk import AT_ONCE, Heard, Program
from harness_eval.core.wall import BUILT, Wall

PASSED, SAYS_NO, BROKEN, LEFT_OUT = "passed", "says no", "broken", "left out"
SCRIPT, PYTHON, RUST = "typescript", "python", "rust"
# Where the programs of the tests look for them (`vitest.config.cts`, `pyproject.toml`).
FILES: Final = {
    SCRIPT: re.compile(r"packages/[^/]+/test/(?:.*/)?[^/]+\.test\.ts"),
    PYTHON: re.compile(r"(?:python|scripts)/tests/(?:.*/)?test_[^/]*\.py"),
    RUST: re.compile(r"crates/([^/]+)/(?:tests/([^/]+)|src/(?:lib|main|bin/[^/]+))\.rs"),
}
# The same for the tests that stand elsewhere, which nobody here starts (`room.ELSEWHERE`).
_APART: Final = {PYTHON: re.compile(r".*/test_[^/]*\.py"), RUST: re.compile(r".*/tests/[^/]+\.rs")}
# Such words begin the message of an assertion in Python, and nothing else begins with them.
_PYTHON_ASSERTS: Final = re.compile(r"\s*(?:assert\b|AssertionError\b|Failed: DID NOT RAISE)")
# One about a promise has no class of its own, but the place that has thrown it.
_SCRIPT_ASSERTS: Final = re.compile(
    r"AssertionError\b|(?:(?!\n\s+at ).)*\n\s+at (?:Assertion|Proxy)\.__VITEST_", re.DOTALL
)
# `expect(() => f(x)).toThrow("too long")` says no also when there is no `f` at all.
_SCRIPT_BREAKS: Final = re.compile(
    r"is not (?:a function|a constructor|defined|iterable)|Cannot (?:read|set) propert"
)
_RUST_LINE: Final = re.compile(r"(?m)^test (\S.*?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)")
_RUST_SAID: Final = r"---- {name} stdout ----\n(.*?)(?=\n---- |\nfailures:|\Z)"
# One with words of its own looks like any other panic, so it counts as broken.
_RUST_ASSERTS: Final = re.compile(
    r"panicked at [^\n]*\nassertion (?:`|failed)|\Anote: test did not panic as expected"
)
_RUST_COUNT: Final = re.compile(r"(?m)^running (\d+) tests?$")
_RUST_END: Final = re.compile(
    r"(?m)^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;"
)
_RUST_HANGS: Final = re.compile(r"(?m)^test (\S+) has been running for over \d+ seconds$")
# So often a program is started again without the tests in it that have hung.
MOST_HANGS: Final = 3
_RUST_NAME: Final = re.compile(r"(?m)^(\S.*): test$")
# What stands in the place of a name, when a file could not be loaded or did not come to its end,
# and when an error came that belongs to none of its tests.
NOT_LOADED: Final = "(no result)"
LOOSE: Final = "(an error outside of its tests)"
_BEHIND: Final = "python/harness_eval/core/behind"

Results = dict[str, str]
# For a test that did not pass: what of all that is closed to it was the reason (`closed.py`), or
# that nothing came from it. The second one can stand at its file.
type Why = dict[str, str]


def language_of(path: str) -> str | None:
    """The language of a test file, or nothing when it is none."""
    return next((name for name, fits in FILES.items() if fits.fullmatch(path)), None)


def elsewhere(path: str) -> str | None:
    """The language of a test file that only the full check runs, or nothing when it is none."""
    if not is_elsewhere(path):
        return None
    return next((name for name, fits in _APART.items() if fits.fullmatch(path)), None)


def of_language(files: Iterable[str], language: str) -> list[str]:
    return sorted(path for path in set(files) if language_of(path) == language)


def run_tests(
    wall: Wall, tree: Path, files: Collection[str], limit_s: float, why: Why | None = None
) -> Results:
    """Every test of these files, by `file::name`. A file about which its program says nothing has
    one broken test. `why` hears for which of them the wall was the reason."""
    found: Results = {}
    why = {} if why is None else why
    for language, run in ((SCRIPT, _vitest), (PYTHON, _pytest), (RUST, _cargo)):
        chosen = of_language(files, language)
        if chosen:
            found |= run(wall, tree, chosen, limit_s, why)
    ran = {file_of(name) for name in found}
    for path in files:
        if path not in ran:
            found[f"{path}::{NOT_LOADED}"] = BROKEN
    return found


def names_in(wall: Wall, tree: Path, files: Collection[str], limit_s: float) -> set[str]:
    """The tests that these files have, without a start of one. The files are loaded for that, so a
    test counts that the code makes out of a table."""
    found: set[str] = set()
    for language, ask in (
        (SCRIPT, _vitest_names),
        (PYTHON, _pytest_names),
        (RUST, _cargo_names),
    ):
        chosen = of_language(files, language)
        if chosen:
            found |= ask(wall, tree, chosen, limit_s)
    return found


def file_of(name: str) -> str:
    return name.split("::", 1)[0]


def _worst(found: Results, name: str, outcome: str) -> None:
    """Two tests can have one name, and then a good one hides nothing."""
    order = (BROKEN, SAYS_NO, LEFT_OUT, PASSED)
    found[name] = min(found.get(name, PASSED), outcome, key=order.index)


def _tell(why: Why, name: str, outcome: str, error: str) -> None:
    if outcome != PASSED and (cause := cause_in(error)):
        why[name] = cause


def because(why: Why, name: str) -> str:
    """For a person, behind what became of a test."""
    said = why.get(name) or why.get(f"{file_of(name)}::{NOT_LOADED}", "")
    is_closed = any(said == one.does for one in CLOSED)
    return f": {'behind the wall a test cannot ' if is_closed else ''}{said}" if said else ""


def _below(tree: Path, name: str) -> str:
    return Path(name).resolve().relative_to(tree.resolve()).as_posix()


# ---- TypeScript: one program for all files, which starts one for each ----


def _ask_vitest(wall: Wall, tree: Path, what: str, files: list[str], limit_s: float) -> Any:
    options = [what, str(AT_ONCE), str(int(wall.quiet_s * 1000))]
    words = [str(wall.tools.node), f"{_BEHIND}/vitest_run.ts", *options, *files]
    (heard,) = wall.run_all([Program(words, reports=True, limit_s=limit_s)], tree, limit_s)
    report = _report(heard)
    if heard.code != 0 or report is None:
        raise CoreError("ERR_TESTS", f"the tests gave no report: {heard.why}")
    if report["strange"]:
        raise CoreError("ERR_TESTS", f"nobody can believe the report: {report['strange'][0]}")
    return report


def _vitest(wall: Wall, tree: Path, files: list[str], limit_s: float, why: Why) -> Results:
    report = _ask_vitest(wall, tree, "run", files, limit_s)
    found: Results = {}
    for file in report["files"]:
        path = _below(tree, file["file"])
        for test in file["tests"]:
            # `pending` is one that never came to its end.
            outcome = {"passed": PASSED, "skipped": LEFT_OUT}.get(test["how"], BROKEN)
            told = test["errors"]
            if test["how"] == "failed" and told and all(map(_is_script_assertion, told)):
                outcome = SAYS_NO
            name = f"{path}::{test['name']}"
            _worst(found, name, outcome)
            _tell(why, name, outcome, "\n".join([*told, *test["causes"]]))
            if test["how"] == "pending":
                why.setdefault(name, "it did not end")
        if file["errors"] or (file["how"] == "failed" and not file["tests"]):
            # A hook that fails behind its tests lets them all pass.
            name = f"{path}::{LOOSE if file['tests'] else NOT_LOADED}"
            found[name] = BROKEN
            _tell(why, name, BROKEN, "\n".join([*file["errors"], *file["causes"]]))
    for loose in report["loose"]:
        # The file can stand beside the error, or only in its words.
        named = [one for one in files if str(tree / one) in f"{loose['file']}\n{loose['error']}"]
        if not named:
            words = f"an error belongs to no test file: {loose['error'][:300]}"
            raise CoreError("ERR_TESTS", words)
        found |= {f"{one}::{LOOSE}": BROKEN for one in named}
    return found


def _vitest_names(wall: Wall, tree: Path, files: list[str], limit_s: float) -> set[str]:
    report = _ask_vitest(wall, tree, "names", files, limit_s)
    return {
        f"{_below(tree, file['file'])}::{test['name']}"
        for file in report["files"]
        for test in file["tests"]
    }


def _is_script_assertion(message: str) -> bool:
    return _SCRIPT_ASSERTS.match(message) is not None and _SCRIPT_BREAKS.search(message) is None


def _report(heard: Heard) -> Any:
    """The report of one program, or nothing when it is not a whole one."""
    if heard.problem:
        return None
    try:
        report = json.loads(heard.told)
    except ValueError:
        return None
    return report if isinstance(report, dict) else None


# ---- Python: one program for each file, as in the check of the repository ----

# Each test with what was said about it, in this order: when, how, the words of an error, and those
# of the errors behind it.
type _Told = dict[str, list[list[str]]]


def _ask_pytest(
    wall: Wall, tree: Path, what: str, files: list[str], limit_s: float, why: Why
) -> dict[str, tuple[int, _Told] | None]:
    """The end and the report of each file. Nothing when it could not be loaded, or when its report
    is no whole one."""
    # `-P`: the folder of that program is no place for modules.
    words = [str(wall.tools.python), "-P", f"{_BEHIND}/pytest_run.py", what]
    asked = [Program([*words, one], reports=True, quiet_s=wall.quiet_s) for one in files]
    said = wall.run_all(asked, tree, limit_s)
    for file, heard in zip(files, said, strict=True):
        _nothing_came(why, file, heard)
    return {file: _of_pytest(heard) for file, heard in zip(files, said, strict=True)}


def _nothing_came(why: Why, file: str, heard: Heard) -> None:
    """The judge itself has stopped the program, or could not use what it said."""
    if heard.problem:
        why[f"{file}::{NOT_LOADED}"] = heard.problem


def _of_pytest(heard: Heard) -> tuple[int, _Told] | None:
    """First come the names of all tests, then what became of each, and last the exit code. What is
    said twice, or about a test that nobody has named, makes all of it worth nothing."""
    try:
        lines = [json.loads(line) for line in heard.told.splitlines()]
        [names] = [line["names"] for line in lines if "names" in line]
        found: _Told = {name: [] for name in names}
        for line in lines:
            if "said" in line:
                told = found[line["name"]]
                if line["said"][0] in [when for when, *_ in told]:
                    return None
                told.append(line["said"])
        is_whole = lines[-1] == {"code": heard.code} and len(names) == len(found)
    except (ValueError, LookupError, TypeError):
        return None
    is_broken = any("broken" in line for line in lines)
    return (heard.code or 0, found) if is_whole and not is_broken and not heard.problem else None


def _pytest(wall: Wall, tree: Path, files: list[str], limit_s: float, why: Why) -> Results:
    found: Results = {}
    for file, report in _ask_pytest(wall, tree, "run", files, limit_s, why).items():
        if report is None:
            found[f"{file}::{NOT_LOADED}"] = BROKEN
            continue
        code, tests = report
        for name, said in tests.items():
            found[name] = _outcome(said)
            words = [word for _, _, *words in said for word in words]
            _tell(why, name, found[name], "\n".join(words))
        # 0 and 1 are the words for tests that passed and failed, and 5 for a file without one. The
        # guard against connections out of this computer has another one.
        if code not in (0, 1, 5):
            found[f"{file}::{LOOSE}"] = BROKEN
    return found


def _outcome(said: list[list[str]]) -> str:
    """Before its test, during it and after it. One that nobody has started is broken."""
    outcome = BROKEN
    for when, how, message, _ in said:
        if how == "failed":
            is_no = when == "call" and _PYTHON_ASSERTS.match(message) is not None
            return SAYS_NO if is_no and outcome == BROKEN else BROKEN
        if how == "skipped":
            outcome = LEFT_OUT
        elif when == "call":
            outcome = PASSED
    return outcome


def _pytest_names(wall: Wall, tree: Path, files: list[str], limit_s: float) -> set[str]:
    reports = _ask_pytest(wall, tree, "names", files, limit_s, {}).values()
    return {name for report in reports if report is not None for name in report[1]}


# ---- Rust: each file is a program of its own, which has to be built first ----


def _built(wall: Wall, tree: Path, files: list[str], limit_s: float) -> dict[str, list[Program]]:
    """The programs of the tests in these files. One that does not build has none. Only here
    somebody may write below the folder of the built programs, and no code of a change works then:
    `in_place` lets no change bring a program that a build starts."""
    programs = _build(wall, tree, files, limit_s, "--workspace")
    if programs is None:
        programs = {}
        for one in files:
            # Otherwise another package that does not build would take this one with it.
            package = f"--package={one.split('/')[1]}"
            programs |= _build(wall, tree, [one], limit_s, package) or {}
    return programs


def _build(
    wall: Wall, tree: Path, files: list[str], limit_s: float, where: str
) -> dict[str, list[Program]] | None:
    chosen: list[str] = []
    for path in files:
        named = FILES[RUST].fullmatch(path)
        assert named is not None
        kind = Path(path).stem if named[2] is None else "test"
        chosen += {"test": ["--test", named[2] or ""], "lib": ["--lib"]}.get(kind, ["--bins"])
    words = [
        *("cargo", "test", "--no-run", "--offline", "--locked", where),
        *("--message-format=json-render-diagnostics", "--jobs", str(AT_ONCE)),
        *chosen,
    ]
    asked = Program(words, limit_s=limit_s, most=64 << 20)
    (heard,) = wall.run_all([asked], tree, limit_s, opened=[tree / BUILT])
    if heard.problem or heard.code != 0:
        return None
    found: dict[str, list[Program]] = {}
    for line in heard.out.splitlines():
        message = json.loads(line) if line.startswith("{") else {}
        if not message.get("executable") or not message["profile"]["test"]:
            continue
        path = _below(tree, message["target"]["src_path"])
        folder = Path(message["manifest_path"]).parent
        if path in files:
            env = {"CARGO_MANIFEST_DIR": str(folder)}
            one = Program([message["executable"]], env, where=folder, quiet_s=wall.quiet_s)
            found.setdefault(path, []).append(one)
    return found


def _cargo(wall: Wall, tree: Path, files: list[str], limit_s: float, why: Why) -> Results:
    found: Results = {}
    built = [(file, one) for file, all_of in _built(wall, tree, files, limit_s).items()
             for one in all_of]  # fmt: skip
    hung: Results = {}
    end = time.monotonic() + limit_s
    for _ in range(MOST_HANGS + 1):
        if not built:
            break
        again: list[tuple[str, Program]] = []
        said = wall.run_all([one for _, one in built], tree, end - time.monotonic())
        for (file, one), heard in zip(built, said, strict=True):
            hanging = set(_RUST_HANGS.findall(heard.out)) if heard.problem else set[str]()
            hanging -= {name for name, _ in _RUST_LINE.findall(heard.out)}
            if hanging:
                # One test that waits for ever would take all others in its file with it.
                hung |= {f"{file}::{name}": BROKEN for name in hanging}
                why.update({f"{file}::{name}": heard.problem for name in hanging})
                again.append((file, _without(one, hanging)))
            else:
                found |= rust_results(file, heard, why)
        built = again
    found |= {f"{file}::{NOT_LOADED}": BROKEN for file, _ in built}
    return found | hung


def _without(one: Program, names: Iterable[str]) -> Program:
    before = [word for word in one.words if word != "--exact"]
    skipped = [word for name in sorted(names) for word in ("--skip", name)]
    return replace(one, words=[*before, *skipped, "--exact"])


def rust_results(file: str, heard: Heard, why: Why) -> Results:
    """What one program has written. Its lines, their numbers at the begin and at the end and the
    exit code have to say the same."""
    lines = _RUST_LINE.findall(heard.out)
    begin, end = _RUST_COUNT.findall(heard.out), _RUST_END.findall(heard.out)
    states = [state for _, state in lines]
    told = [str(states.count(state)) for state in ("ok", "FAILED", "ignored")]
    is_whole = (
        not heard.problem
        and begin == [str(len(lines))]
        and end == [tuple(told)]
        and len({name for name, _ in lines}) == len(lines)
        # 101 is the word of a test program with a test that failed.
        and heard.code == (101 if "FAILED" in states else 0)
    )
    if not is_whole:
        _nothing_came(why, file, heard)
        return {f"{file}::{NOT_LOADED}": BROKEN}
    found: Results = {}
    for name, state in lines:
        outcome = {"ok": PASSED, "ignored": LEFT_OUT}.get(state, BROKEN)
        if outcome == BROKEN:
            words = re.search(_RUST_SAID.format(name=re.escape(name)), heard.out, re.DOTALL)
            if words is not None and _RUST_ASSERTS.search(words[1]):
                outcome = SAYS_NO
            _tell(why, f"{file}::{name}", outcome, words[1] if words else "")
        found[f"{file}::{name}"] = outcome
    return found


def _cargo_names(wall: Wall, tree: Path, files: list[str], limit_s: float) -> set[str]:
    built = [(file, one) for file, all_of in _built(wall, tree, files, limit_s).items()
             for one in all_of]  # fmt: skip
    if not built:
        return set()
    asked = [replace(one, words=[*one.words, "--list"]) for _, one in built]
    said = wall.run_all(asked, tree, limit_s)
    return {
        f"{file}::{name}"
        for (file, _), heard in zip(built, said, strict=True)
        for name in _RUST_NAME.findall(heard.out)
    }
