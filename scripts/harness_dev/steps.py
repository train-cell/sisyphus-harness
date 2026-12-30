"""The steps of `scripts/check.sh` (plan §19.3). Each one runs real tools and reports honestly.

A step passes only when its tool ran, succeeded and, for tests, really ran every test file.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from harness_dev import results as collect
from harness_dev import ring0
from harness_dev.packages import cargo_packages
from harness_dev.plan_trace import is_chunk_done
from harness_dev.repo import CheckError, tracked_and_new_files
from harness_dev.rust_places import left_out_here, rust_places

PASSED, FAILED, NOT_APPLICABLE = "passed", "failed", "not-applicable"
RUST, SCRIPT, PYTHON = "rust", "typescript", "python"
# Every file with such a name must show up in the results, wherever somebody put it.
TEST_FILES = {
    RUST: re.compile(r"(?:crates|apps/[^/]+)/[^/]+/tests/[^/]+\.rs"),
    SCRIPT: re.compile(r"(?:packages|apps)/.*\.(?:test|spec)\.[cm]?[jt]sx?"),
    PYTHON: re.compile(
        r"(?:python|scripts|docs/guides/check|packaging)/(?:.*/)?(?:test_[^/]*|[^/]*_test)\.py"
    ),
}


# The slowest file has a test with some hundred attempts of the arena: 17 minutes alone, and more
# than twice as long on a busy machine. One that takes longer than this hangs.
PYTHON_FILE_LIMIT_S = 3600
# How long each of them took last time. Only their order hangs on it.
PYTHON_TIMES = "python-times.json"
GUIDES_CHECK = Path("docs/guides/check/run.py")
# The program, the path of its main source file and the folder of its package.
RustProgram = tuple[Path, str, Path]


@dataclass
class Outcome:
    status: str
    note: str = ""
    tests: dict[str, str] = field(default_factory=dict)
    # The test files with a failed test, when nothing else was wrong with the step. Each of them may
    # run once more, alone (docs/DECISIONS.md, D53).
    failed_files: list[str] = field(default_factory=list)
    # What the program of the step ended with, when it has one program.
    exit_code: int | None = None


@dataclass(frozen=True)
class FileRun:
    """What one test file has said."""

    name: str
    tests: dict[str, str]
    # Why it did not pass. None: it did.
    problem: str | None = None
    # A test of it failed. It did not crash or hang, and it did not lose a result.
    only_failed: bool = False


@dataclass
class Context:
    root: Path
    mode: str
    languages: set[str]
    changed: list[str]
    log_dir: Path
    # Filled in by the step that builds them.
    rust_programs: list[RustProgram] | None = None
    # The programs that are no tests, each with its digest right after its build.
    built: dict[Path, str] = field(default_factory=dict)

    @property
    def full(self) -> bool:
        return self.mode == "full"


@dataclass(frozen=True)
class Step:
    name: str
    run: Callable[[Context], Outcome]
    needs: tuple[str, ...] = ()
    language: str | None = None
    full_only: bool = False
    applies: Callable[[Context], str | None] = lambda _context: None


def command(context: Context, name: str, args: list[str]) -> Outcome:
    log = context.log_dir / f"{name}.log"
    with log.open("ab") as handle:
        handle.write(f"$ {' '.join(args)}\n".encode())
        handle.flush()
        process = subprocess.run(
            args, cwd=context.root, stdout=handle, stderr=subprocess.STDOUT, check=False
        )
    if process.returncode == 0:
        return Outcome(PASSED)
    note = f"exit code {process.returncode}, see {log}"
    return Outcome(FAILED, note, exit_code=process.returncode)


def in_order(context: Context, name: str, *commands: list[str]) -> Outcome:
    if not commands:
        raise CheckError("this step has nothing to run")
    for args in commands:
        outcome = command(context, name, args)
        if outcome.status != PASSED:
            return outcome
    return Outcome(PASSED)


def cargo(context: Context, name: str, args: list[str], *rest: str) -> Outcome:
    """The same command in every Cargo workspace that can be built on this system."""
    cargo_packages(context.root)
    places = rust_places(context.root)
    commands = [
        [*args, "--manifest-path", str(place.manifest), *rest]
        for place in places
        if place.is_checked_here
    ]
    outcome = in_order(context, name, *commands)
    return and_note(outcome, left_out_here(places))


def and_note(outcome: Outcome, note: str) -> Outcome:
    outcome.note = "; ".join(text for text in (outcome.note, note) if text)
    return outcome


def python(*args: str) -> list[str]:
    return tool("python", *args)


def tool(*args: str) -> list[str]:
    # --locked: a dependency that is missing in uv.lock stops the check.
    return ["uv", "run", "--locked", "--offline", *args]


def node_bin(context: Context, name: str) -> str:
    return str(context.root / "node_modules" / ".bin" / name)


def forgotten(language: str, names: Iterable[str], ran: set[str]) -> list[str]:
    """Test files that no test program picked up. In TypeScript the browser tests have another
    runner, and a file below `fixtures` is the input of a test."""
    apart = re.compile(r"/(?:e2e|fixtures)/")
    return [
        name
        for name in names
        if TEST_FILES[language].fullmatch(name)
        and name not in ran
        and not (language == SCRIPT and apart.search(name))
    ]


def judged(outcome: Outcome, left_out: list[str]) -> Outcome:
    """A step with tests passes only when tests ran and no test file was left out."""
    if outcome.status != PASSED:
        return outcome
    if not outcome.tests:
        return Outcome(FAILED, "no test ran")
    if left_out:
        return Outcome(FAILED, f"test files that did not run: {', '.join(left_out)}", outcome.tests)
    return Outcome(PASSED, f"{len(outcome.tests)} test(s)", outcome.tests)


def judge_files(context: Context, language: str, outcome: Outcome) -> Outcome:
    ran = {name.split("::", 1)[0] for name in outcome.tests}
    return judged(outcome, forgotten(language, tracked_and_new_files(context.root), ran))


# Static steps


def step_format(context: Context) -> Outcome:
    commands: list[list[str]] = []
    places = rust_places(context.root) if RUST in context.languages else []
    for place in places:
        if place.is_checked_here:
            manifest = ["--manifest-path", str(place.manifest)]
            commands.append(["cargo", "fmt", "--all", *manifest, "--check"])
    if PYTHON in context.languages:
        commands.append(tool("ruff", "format", "--check", "."))
    if SCRIPT in context.languages:
        commands.append([node_bin(context, "biome"), "ci", "--error-on-warnings", "."])
    if not commands:
        return Outcome(NOT_APPLICABLE, "no code change")
    return and_note(in_order(context, "format", *commands), left_out_here(places))


def step_lint_rust(context: Context) -> Outcome:
    args = ["cargo", "clippy", "--workspace", "--all-targets", "--locked", "--offline", "--quiet"]
    return cargo(context, "lint-rust", args, "--", "-D", "warnings")


def step_lint_python(context: Context) -> Outcome:
    return command(context, "lint-python", tool("ruff", "check", "."))


def python_type_commands() -> list[list[str]]:
    # The files of the release are no package: they run from their own folder, with its own path.
    release = tool("mypy", "--config-file", "packaging/mypy.ini", "packaging")
    return [tool("mypy", "python", "scripts", "docs/guides/check"), release]


def step_types_python(context: Context) -> Outcome:
    return in_order(context, "types-python", *python_type_commands())


def step_types_typescript(context: Context) -> Outcome:
    apps = [folder.parent for folder in sorted(context.root.glob("apps/*/package.json"))]
    # An app without its own tsconfig.json fails here: nobody would check its types.
    projects = [folder / "tsconfig.json" for folder in [context.root, *apps]]
    commands = [[node_bin(context, "tsc"), "--noEmit", "-p", str(item)] for item in projects]
    return in_order(context, "types-typescript", *commands)


def step_codegen(context: Context) -> Outcome:
    return command(context, "codegen", python("scripts/codegen.py", "--check"))


def step_licenses(context: Context) -> Outcome:
    return command(context, "licenses", python("scripts/licenses.py", "--root", str(context.root)))


def step_private(context: Context) -> Outcome:
    args = ["scripts/scan_private.py", "--root", str(context.root)]
    if context.mode == "changed" and context.changed:
        args += [name for name in context.changed if (context.root / name).is_file()]
    return command(context, "private-data", python(*args))


def step_stubs(context: Context) -> Outcome:
    args = ["-m", "harness_eval.stub_audit", "--root", str(context.root)]
    if context.mode == "changed" and context.changed:
        args += [name for name in context.changed if (context.root / name).is_file()]
    return command(context, "stub-audit", python(*args))


def step_doubles(context: Context) -> Outcome:
    """A stand-in for a part of ours without its reason. All tests are read, because they are read
    in seconds, and because the list of what comes later has to be true for all of them."""
    args = ["scripts/find_doubles.py", "--root", str(context.root)]
    return command(context, "test-doubles", python(*args))


def step_public_plan(context: Context) -> Outcome:
    return command(context, "public-plan", python("scripts/public_plan.py", "--check"))


def step_seal(context: Context) -> Outcome:
    """After sealing, a change of Ring 0 fails until a person has sealed again (§6.3)."""
    return command(context, "ring0-seal", ["bash", "scripts/seal_ring0.sh", "--verify"])


def step_frozen(context: Context) -> Outcome:
    return command(context, "frozen-suite", python("-m", "harness_eval.graders", "verify-frozen"))


def step_prompt_budget(context: Context) -> Outcome:
    script = "packages/tools/src/prompt-budget-cli.ts"
    return command(context, "prompt-budget", ["node", script, "--check"])


# Tests


# `test_differential.py` builds this one again by itself, and then it is another file.
BUILT_BY_A_TEST = "contract-check"


def build_rust(context: Context, step: str) -> list[RustProgram]:
    """Build everything once, and keep the list of the test programs."""
    cargo_packages(context.root)
    log = context.log_dir / f"{step}.log"
    args = ["cargo", "build", "--workspace", "--all-targets", "--locked", "--offline"]
    said: list[str] = []
    context.built = {}
    for place in rust_places(context.root):
        if not place.is_checked_here:
            continue
        with log.open("ab") as handle:
            built = subprocess.run(
                [
                    *args,
                    "--message-format=json-render-diagnostics",
                    "--manifest-path",
                    str(place.manifest),
                ],
                cwd=context.root,
                stdout=subprocess.PIPE,
                stderr=handle,
                check=False,
            )
        if built.returncode != 0:
            raise CheckError(f"the Rust programs do not build, see {log}")
        lines = built.stdout.decode().splitlines()
        said += lines
        for program in programs_in(lines):
            in_its_place(context, program)
            if any(program.name.casefold() == other.name.casefold() for other in context.built):
                raise CheckError(f"two programs are called {program.name}, and one is in the way")
            context.built[program] = digest(program)
    # A build script runs with all rights of the person, also the one of an app.
    if changed := replaced(context):
        raise CheckError("; ".join(changed))
    for program in [one for one in context.built if one.name == BUILT_BY_A_TEST]:
        del context.built[program]
    programs: list[RustProgram] = []
    for line in said:
        message = json.loads(line)
        if message.get("reason") != "compiler-artifact" or not message.get("executable"):
            continue
        if message["profile"]["test"]:
            source = Path(message["target"]["src_path"]).relative_to(context.root).as_posix()
            folder = Path(message["manifest_path"]).parent
            programs.append((Path(message["executable"]), source, folder))
    context.rust_programs = programs
    return programs


def replaced(context: Context) -> list[str]:
    """What is wrong with the programs that were built. The check asks again at its end: a test runs
    with all rights too, and the tests after it start what it has left. One that puts the right
    program back is not seen, nor one that changes what cargo keeps for its next build."""
    return [
        f"{program.name} is not the program that was built"
        for program, sha256 in context.built.items()
        if not program.is_file() or digest(program) != sha256
    ]


def digest(program: Path) -> str:
    with program.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def programs_in(lines: list[str]) -> list[Path]:
    """The programs that a build has made, without those of the tests."""
    told = [json.loads(line) for line in lines]
    return [
        Path(one["executable"])
        for one in told
        if one.get("reason") == "compiler-artifact"
        and one.get("executable")
        and "bin" in one["target"]["kind"]
        and not one["profile"]["test"]
    ]


def in_its_place(context: Context, program: Path) -> None:
    """The tests of the other languages start the programs in one fixed folder (`scripts/env.sh`).
    With a setting of cargo they land in another one, and an old kernel would pass for the new."""
    place = Path(os.environ.get("CARGO_TARGET_DIR") or context.root / "target") / "debug"
    if program.parent.resolve() != place.resolve():
        raise CheckError(f"cargo has built {program.name} in another place than {place}: {program}")


def step_test_rust(context: Context) -> Outcome:
    programs = context.rust_programs
    if programs is None:  # `--only test-rust`
        programs = build_rust(context, "test-rust")
    log = context.log_dir / "test-rust.log"
    with ThreadPoolExecutor(max_workers=6) as pool:
        runs = list(pool.map(lambda item: rust_file(log, item), programs))
    ran = {source for _program, source, _folder in programs}
    places = rust_places(context.root)
    apart = tuple(f"{place.folder}/" for place in places if not place.is_checked_here)
    names = [name for name in tracked_and_new_files(context.root) if not name.startswith(apart)]
    return and_note(judge_runs(runs, forgotten(RUST, names, ran)), left_out_here(places))


def judge_runs(runs: list[FileRun], left_out: list[str]) -> Outcome:
    """The result of a step whose test files have a program of their own each. A file that did not
    run is told beside one that failed too, or a second look at that one would hide it."""
    tests = {name: state for run in runs for name, state in run.tests.items()}
    broken = [run for run in runs if run.problem]
    if not broken:
        return judged(Outcome(PASSED, tests=tests), left_out)
    names = {run.name for run in broken}
    problems = [run.problem or "" for run in broken]
    problems += [f"{name} (did not run)" for name in left_out if name not in names]
    may_run_again = all(run.only_failed for run in broken) and len(problems) == len(broken)
    files = sorted(run.name for run in broken) if may_run_again else []
    return Outcome(FAILED, f"failed: {', '.join(sorted(problems))}", tests, files)


# Several files run at once and write into one log.
LOG_GUARD = threading.Lock()


def rust_file(log: Path, item: RustProgram) -> FileRun:
    program, source, folder = item
    environment = {**os.environ, "CARGO_MANIFEST_DIR": str(folder)}
    done = subprocess.run(
        [str(program)], cwd=folder, env=environment, capture_output=True, check=False
    )
    output = done.stdout.decode(errors="replace")
    found = collect.rust_results(source, output)
    problem = None
    if not collect.is_complete_rust_output(output, found):
        problem = f"{source} (its output does not name every test)"
    elif done.returncode != 0:
        problem = source
    with LOG_GUARD, log.open("a", encoding="utf-8") as handle:
        handle.write(f"== {source}\n{output}\n{done.stderr.decode(errors='replace')}\n")
    # 101 is the word of the test program itself. Another number means that it died afterwards.
    only_failed = problem == source and done.returncode == 101 and collect.FAILED in found.values()
    return FileRun(source, found, problem, only_failed)


def step_build_kernel(context: Context) -> Outcome:
    """The only step that builds programs. Cargo puts a finished program in its place anew with each
    build, also when nothing changed, and the tests of the other languages start the kernel from
    there. So nothing may build while they run."""
    # The programs of the tests may have more features of a library than the product has.
    args = ["cargo", "check", "--workspace", "--lib", "--bins", "--locked", "--offline", "--quiet"]
    outcome = cargo(context, "build-rust", args)
    if outcome.status == PASSED:
        build_rust(context, "build-rust")
    return outcome


def step_build_web(context: Context) -> Outcome:
    """The page that the command `web` serves. It is in no commit, so a fresh checkout has none, and
    the tests that open it would find one of yesterday, or nothing."""
    vite = [node_bin(context, "vite"), "build", str(context.root / "apps" / "web")]
    return command(context, "build-web", [*vite, "--logLevel", "warn"])


def step_test_typescript(context: Context) -> Outcome:
    report = context.log_dir / "vitest.json"
    report.unlink(missing_ok=True)
    args = [node_bin(context, "vitest"), "run", "--reporter=default", "--reporter=json"]
    outcome = command(context, "test-typescript", [*args, f"--outputFile.json={report}"])
    if report.is_file():
        outcome.tests = collect.vitest_results(context.root, report)
    log = context.log_dir / "test-typescript.log"
    # 1 is the word of vitest itself. Another number means that it died after its report.
    if outcome.exit_code == 1 and not has_loose_error(log):
        ran = {name.split("::", 1)[0] for name in outcome.tests}
        if not forgotten(SCRIPT, tracked_and_new_files(context.root), ran):
            outcome.failed_files = files_with_a_failure(outcome.tests)
    return judge_files(context, SCRIPT, outcome)


def files_with_a_failure(tests: dict[str, str]) -> list[str]:
    return sorted({name.split("::")[0] for name, state in tests.items() if state == collect.FAILED})


# The words of vitest for an error outside of every test file. Its report does not have them.
# The last one is the word of Node when an error ends it, with the exit code of a failed test.
LOOSE_ERROR = re.compile(
    r"Unhandled (?:Source )?Error|Unhandled Rejection|error during close|^Node\.js v\d",
    re.MULTILINE,
)


def has_loose_error(log: Path) -> bool:
    """An error outside of every test, which vitest cannot lay to a file."""
    return bool(LOOSE_ERROR.search(log.read_text(encoding="utf-8", errors="replace")))


def typescript_file(context: Context, name: str, log: str) -> FileRun:
    report = context.log_dir / "vitest-again.json"
    report.unlink(missing_ok=True)
    args = [node_bin(context, "vitest"), "run", "--reporter=default", "--reporter=json"]
    outcome = command(context, log, [*args, f"--outputFile.json={report}", name])
    tests = collect.vitest_results(context.root, report) if report.is_file() else {}
    # The name is a filter for vitest, which can find a second file too.
    tests = {key: state for key, state in tests.items() if key.startswith(f"{name}::")}
    return FileRun(name, tests, None if outcome.status == PASSED else name)


class Room:
    """How many test files of Python may run at once: six at any time, and up to twelve while this
    computer has processors left, which is so when the other languages have ended. There is one
    place more or less only after a while, so that the load can tell of the one before."""

    ALWAYS, MOST, PAUSE_S = 6, 12, 15.0

    def __init__(self) -> None:
        self._change = threading.Condition()
        self._running, self._places = 0, self.ALWAYS
        self._last = time.monotonic()

    def _has_place(self) -> bool:
        now = time.monotonic()
        if now - self._last >= self.PAUSE_S:
            self._last = now
            is_quiet = os.getloadavg()[0] < (os.cpu_count() or 1)
            wanted = self._places + (1 if is_quiet else -1)
            self._places = min(self.MOST, max(self.ALWAYS, wanted))
        return self._running < self._places

    def __enter__(self) -> None:
        with self._change:
            while not self._has_place():
                self._change.wait(timeout=1)
            self._running += 1

    def __exit__(self, *_of: object) -> None:
        with self._change:
            self._running -= 1
            self._change.notify()


def each_in_turn(names: list[str], run_one: Callable[[str], FileRun]) -> list[FileRun]:
    """Runs each file once, in this order. A name is taken only when there is a place for it, or
    whoever has just ended would go before those that wait, which are the slow ones."""
    room, waiting = Room(), queue.SimpleQueue[str]()
    for name in names:
        waiting.put(name)

    def run_next(_number: int) -> FileRun:
        with room:
            return run_one(waiting.get_nowait())

    with ThreadPoolExecutor(max_workers=Room.MOST) as pool:
        return list(pool.map(run_next, range(len(names))))


def step_test_python(context: Context) -> Outcome:
    """Each test file has a pytest of its own, and a few of them run at once, the slow ones first.
    The exit code alone proves nothing, because a test can end the program with 0. So every test
    that pytest chose has to be in the results, and a file speaks only for itself."""
    names = forgotten(PYTHON, tracked_and_new_files(context.root), set())
    times_file = context.log_dir / PYTHON_TIMES
    times = last_times(times_file)
    # One that nobody has seen yet may be the slowest of all. Among those the large ones begin.
    names.sort(
        key=lambda name: (times.get(name, math.inf), (context.root / name).stat().st_size),
        reverse=True,
    )
    reports = context.log_dir / "pytest"
    shutil.rmtree(reports, ignore_errors=True)
    reports.mkdir()
    log = context.log_dir / "test-python.log"

    def run_one(name: str) -> FileRun:
        begin = time.monotonic()
        run = python_file(context, name, reports / f"{names.index(name)}.json", log)
        times[name] = round(time.monotonic() - begin, 1)
        return run

    runs = each_in_turn(names, run_one)
    now = {name: times[name] for name in names}
    # The tests have run. Without these times only the next order is another one.
    with contextlib.suppress(OSError):
        times_file.write_text(json.dumps(now, indent=1, sort_keys=True), encoding="utf-8")
    ran = {run.name for run in runs if run.tests}
    return judge_runs(runs, forgotten(PYTHON, tracked_and_new_files(context.root), ran))


def last_times(path: Path) -> dict[str, float]:
    """Nothing, when somebody has damaged the file: then the size decides. A number can also be too
    long for a time, and brackets can be too deep to be read."""
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(found, dict):
            return {}
        return {name: float(took) for name, took in found.items() if type(took) in (int, float)}
    except (OSError, ValueError, OverflowError, RecursionError):
        return {}


def python_file(context: Context, name: str, report: Path, log: Path) -> FileRun:
    output = report.with_suffix(".log")
    with output.open("wb") as handle:
        done = subprocess.run(
            tool("pytest", name),
            cwd=context.root,
            env={
                **os.environ,
                "HARNESS_PYTEST_RESULTS": str(report),
                "HARNESS_PYTEST_LIMIT_S": str(PYTHON_FILE_LIMIT_S),
            },
            stdout=handle,
            stderr=subprocess.STDOUT,
            check=False,
        )
    hang = report.with_suffix(".hang")
    places = hang.read_bytes() if hang.is_file() else b""
    found = collect.pytest_results(report, name)
    problem = None
    if places:
        problem = f"{name} (no end)"
    elif done.returncode != 0 or not set(found.values()) <= {collect.PASSED, collect.SKIPPED}:
        problem = name
    with LOG_GUARD, log.open("ab") as handle:
        handle.write(f"== {name}\n".encode() + output.read_bytes() + places + b"\n")
    states = set(found.values())
    # 1 is the word of pytest itself. Another number means that it was stopped or died afterwards.
    only_failed = (
        problem == name
        and done.returncode == 1
        and collect.FAILED in states
        and states <= {collect.PASSED, collect.SKIPPED, collect.FAILED}
    )
    return FileRun(name, found, problem, only_failed)


def run_alone(context: Context, step: str, name: str) -> FileRun:
    """One test file of a step once more, with nothing beside it. It has a log of its own."""
    log = f"{step}.again"
    if step == "test-rust":
        programs = [item for item in context.rust_programs or [] if item[1] == name]
        if len(programs) != 1:
            raise CheckError(f"{name} is not one test program")
        return rust_file(context.log_dir / f"{log}.log", programs[0])
    if step == "test-typescript":
        return typescript_file(context, name, log)
    if step == "test-browser":
        return browser_file(context, name, log)
    report = context.log_dir / "pytest-again.json"
    for old in (report, report.with_suffix(".hang")):
        old.unlink(missing_ok=True)
    return python_file(context, name, report, context.log_dir / f"{log}.log")


def step_test_docs_rust(context: Context) -> Outcome:
    args = ["cargo", "test", "--workspace", "--doc", "--locked", "--offline", "--quiet"]
    return cargo(context, "test-rust-docs", args)


BROWSER_TESTS = "apps/web/e2e"


def step_test_browser(context: Context) -> Outcome:
    report = context.log_dir / "playwright.json"
    outcome = playwright(context, "test-browser", report)
    ran = {name.split("::", 1)[0] for name in outcome.tests}
    left_out = [
        name
        for name in tracked_and_new_files(context.root)
        if name.startswith(f"{BROWSER_TESTS}/") and TEST_FILES[SCRIPT].fullmatch(name)
        # A file below `fixtures` is the input of a test.
        if "/fixtures/" not in name and name not in ran
    ]
    # 1 is also the word of Playwright for much that is no failed test.
    if outcome.exit_code == 1 and outcome.tests and not left_out:
        if collect.only_tests_failed(report):
            outcome.failed_files = files_with_a_failure(outcome.tests)
    # A file can ask for more tries by itself, and then Playwright ends with 0 all the same.
    red = [name for name, state in outcome.tests.items() if state == collect.FAILED]
    if outcome.status == PASSED and red:
        return Outcome(FAILED, f"tests that did not simply pass: {', '.join(red)}", outcome.tests)
    return judged(outcome, left_out)


def playwright(context: Context, log: str, report: Path, *more: str) -> Outcome:
    report.unlink(missing_ok=True)
    os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"] = str(report)
    config = str(context.root / "apps" / "web" / "playwright.config.ts")
    # What a test compares with is in the repository. Else the first run writes it, and the second
    # look finds its own words.
    how = ["--reporter=json", "--update-snapshots=none", "-c", config]
    args = [node_bin(context, "playwright"), "test", *how, *more]
    outcome = command(context, log, args)
    if report.is_file():
        outcome.tests = collect.playwright_results(report, BROWSER_TESTS)
    return outcome


def browser_file(context: Context, name: str, log: str) -> FileRun:
    # Playwright empties its folder first, and the pictures of the first run are to stay.
    kept = str(context.log_dir / "playwright-again")
    # It takes a pattern for the whole path, and other names may have this one in them.
    only = f"^{re.escape(str(context.root.resolve() / name))}$"
    report = context.log_dir / "playwright-again.json"
    outcome = playwright(context, log, report, "--output", kept, only)
    return FileRun(name, outcome.tests, None if outcome.status == PASSED else name)


def step_demo(context: Context) -> Outcome:
    script = context.root / "scripts" / "demo.sh"
    return command(context, "demo", ["bash", str(script), "--blocked-network"])


def step_docs(context: Context) -> Outcome:
    """Runs the commands of the guides and of the README, and follows their links. No command of a
    guide needs a network, so on a Mac none is there; elsewhere nothing closes it for a command."""
    guides = tool("python", str(GUIDES_CHECK), "--root", ".")
    is_closed = os.environ.get("HARNESS_NO_NETWORK") == "1"
    wall = [] if is_closed or sys.platform != "darwin" else ["bash", "scripts/no-network.sh"]
    return command(context, "docs", [*wall, *guides])


def arrives_with(chunk: str, path: str, what: str) -> Callable[[Context], str | None]:
    """A part that a later chunk brings. Once that chunk is done, a missing part is a failure."""

    def reason(context: Context) -> str | None:
        if (context.root / path).exists() or is_chunk_done(context.root, chunk):
            return None
        return f"no {what} exists before {chunk}"

    return reason


def only_when_sealed(context: Context) -> str | None:
    return None if ring0.is_sealed(context.root) else "Ring 0 is not sealed yet"


STEPS = (
    Step("format", step_format),
    Step("codegen", step_codegen),
    Step("licenses", step_licenses),
    Step("private-data", step_private),
    Step("stub-audit", step_stubs),
    Step("test-doubles", step_doubles),
    Step("public-plan", step_public_plan),
    Step("ring0-seal", step_seal, applies=only_when_sealed),
    Step("lint-python", step_lint_python, language=PYTHON),
    Step("types-python", step_types_python, language=PYTHON),
    Step("types-typescript", step_types_typescript, language=SCRIPT),
    Step("lint-rust", step_lint_rust, language=RUST),
    Step("build-rust", step_build_kernel, needs=("lint-rust",)),
    Step("test-rust", step_test_rust, needs=("build-rust", "build-web"), language=RUST),
    Step(
        "frozen-suite",
        step_frozen,
        applies=arrives_with("M0.5", "evals/frozen", "frozen suite"),
    ),
    # No run of an agent is kept from what these two start, so they wait until the kernel is built.
    Step(
        "prompt-budget",
        step_prompt_budget,
        needs=("build-rust",),
        applies=arrives_with("M1.5", "packages/tools/src/prompt-budget-cli.ts", "direct tool"),
    ),
    Step(
        "build-web",
        step_build_web,
        needs=("build-rust",),
        language=SCRIPT,
        applies=arrives_with("M2.7", "apps/web/vite.config.ts", "web page"),
    ),
    Step(
        "test-typescript",
        step_test_typescript,
        needs=("build-rust", "build-web"),
        language=SCRIPT,
    ),
    Step("test-python", step_test_python, needs=("build-rust",), language=PYTHON),
    Step("test-rust-docs", step_test_docs_rust, needs=("test-rust",), full_only=True),
    Step(
        "test-browser",
        step_test_browser,
        needs=("build-rust", "build-web", "test-typescript"),
        full_only=True,
        applies=arrives_with("M2.7", "apps/web/playwright.config.ts", "web page"),
    ),
    Step(
        "demo",
        step_demo,
        needs=("build-rust",),
        full_only=True,
        applies=arrives_with("M0.3", "scripts/demo.sh", "demo"),
    ),
    Step(
        "docs",
        step_docs,
        needs=("build-rust",),
        full_only=True,
        applies=arrives_with("M8.3", str(GUIDES_CHECK), "check of the guides"),
    ),
)
