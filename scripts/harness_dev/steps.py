"""The steps of `scripts/check.sh` (plan §19.3). Each one runs real tools and reports honestly.

A step passes only when its tool ran, succeeded and, for tests, really ran every test file.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from harness_dev import results as collect
from harness_dev import ring0
from harness_dev.plan_trace import is_chunk_done
from harness_dev.repo import CheckError, tracked_and_new_files

PASSED, FAILED, NOT_APPLICABLE = "passed", "failed", "not-applicable"
RUST, SCRIPT, PYTHON = "rust", "typescript", "python"
# Every file with such a name must show up in the results, wherever somebody put it.
TEST_FILES = {
    RUST: re.compile(r"crates/[^/]+/tests/[^/]+\.rs"),
    SCRIPT: re.compile(r"(?:packages|apps)/.*\.(?:test|spec)\.[cm]?[jt]sx?"),
    PYTHON: re.compile(r"(?:python|scripts)/(?:.*/)?(?:test_[^/]*|[^/]*_test)\.py"),
}


# The slowest file needs some minutes on a busy machine. One that takes longer hangs.
PYTHON_FILE_LIMIT_S = 1800
# The program, the path of its main source file and the folder of its package.
RustProgram = tuple[Path, str, Path]


@dataclass
class Outcome:
    status: str
    note: str = ""
    tests: dict[str, str] = field(default_factory=dict)


@dataclass
class Context:
    root: Path
    mode: str
    languages: set[str]
    changed: list[str]
    log_dir: Path
    # Filled in by the step that builds them.
    rust_programs: list[RustProgram] | None = None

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
    return Outcome(FAILED, f"exit code {process.returncode}, see {log}")


def in_order(context: Context, name: str, *commands: list[str]) -> Outcome:
    if not commands:
        raise CheckError("this step has nothing to run")
    for args in commands:
        outcome = command(context, name, args)
        if outcome.status != PASSED:
            return outcome
    return Outcome(PASSED)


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
    if RUST in context.languages:
        commands.append(["cargo", "fmt", "--all", "--check"])
    if PYTHON in context.languages:
        commands.append(tool("ruff", "format", "--check", "."))
    if SCRIPT in context.languages:
        commands.append([node_bin(context, "biome"), "ci", "--error-on-warnings", "."])
    if not commands:
        return Outcome(NOT_APPLICABLE, "no code change")
    return in_order(context, "format", *commands)


def step_lint_rust(context: Context) -> Outcome:
    args = ["cargo", "clippy", "--workspace", "--all-targets", "--locked", "--offline", "--quiet"]
    return command(context, "lint-rust", [*args, "--", "-D", "warnings"])


def step_lint_python(context: Context) -> Outcome:
    return command(context, "lint-python", tool("ruff", "check", "."))


def step_types_python(context: Context) -> Outcome:
    return command(context, "types-python", tool("mypy", "python", "scripts"))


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


def build_rust(context: Context, step: str) -> list[RustProgram]:
    """Build everything once, and keep the list of the test programs."""
    log = context.log_dir / f"{step}.log"
    args = ["cargo", "build", "--workspace", "--all-targets", "--locked", "--offline"]
    with log.open("ab") as handle:
        built = subprocess.run(
            [*args, "--message-format=json-render-diagnostics"],
            cwd=context.root,
            stdout=subprocess.PIPE,
            stderr=handle,
            check=False,
        )
    if built.returncode != 0:
        raise CheckError(f"the Rust programs do not build, see {log}")
    programs: list[RustProgram] = []
    for line in built.stdout.decode().splitlines():
        message = json.loads(line)
        if message.get("reason") != "compiler-artifact" or not message.get("executable"):
            continue
        if message["profile"]["test"]:
            source = Path(message["target"]["src_path"]).relative_to(context.root).as_posix()
            folder = Path(message["manifest_path"]).parent
            programs.append((Path(message["executable"]), source, folder))
    context.rust_programs = programs
    return programs


def step_test_rust(context: Context) -> Outcome:
    programs = context.rust_programs
    if programs is None:  # `--only test-rust`
        programs = build_rust(context, "test-rust")
    tests: dict[str, str] = {}
    broken: list[str] = []
    guard = threading.Lock()

    def run_one(item: RustProgram) -> None:
        program, source, folder = item
        environment = {**os.environ, "CARGO_MANIFEST_DIR": str(folder)}
        done = subprocess.run(
            [str(program)], cwd=folder, env=environment, capture_output=True, check=False
        )
        output = done.stdout.decode(errors="replace")
        with guard:
            found = collect.rust_results(source, output)
            tests.update(found)
            if done.returncode != 0:
                broken.append(source)
            elif not collect.is_complete_rust_output(output, found):
                broken.append(f"{source} (its output does not name every test)")
            with (context.log_dir / "test-rust.log").open("a", encoding="utf-8") as handle:
                handle.write(f"== {source}\n{output}\n{done.stderr.decode(errors='replace')}\n")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(run_one, programs))
    if broken:
        return Outcome(FAILED, f"failed: {', '.join(sorted(broken))}", tests)
    ran = {source for _program, source, _folder in programs}
    left_out = forgotten(RUST, tracked_and_new_files(context.root), ran)
    return judged(Outcome(PASSED, tests=tests), left_out)


def step_build_kernel(context: Context) -> Outcome:
    """The only step that builds programs. Cargo puts a finished program in its place anew with each
    build, also when nothing changed, and the tests of the other languages start the kernel from
    there. So nothing may build while they run."""
    # The programs of the tests may have more features of a library than the product has.
    args = ["cargo", "check", "--workspace", "--lib", "--bins", "--locked", "--offline", "--quiet"]
    outcome = command(context, "build-rust", args)
    if outcome.status == PASSED:
        build_rust(context, "build-rust")
    return outcome


def step_test_typescript(context: Context) -> Outcome:
    report = context.log_dir / "vitest.json"
    report.unlink(missing_ok=True)
    args = [node_bin(context, "vitest"), "run", "--reporter=default", "--reporter=json"]
    outcome = command(context, "test-typescript", [*args, f"--outputFile.json={report}"])
    if report.is_file():
        outcome.tests = collect.vitest_results(context.root, report)
    return judge_files(context, SCRIPT, outcome)


def step_test_python(context: Context) -> Outcome:
    """Each test file has a pytest of its own, and a few of them run at once, the large ones first.
    The exit code alone proves nothing, because a test can end the program with 0. So every test
    that pytest chose has to be in the results, and a file speaks only for itself."""
    names = forgotten(PYTHON, tracked_and_new_files(context.root), set())
    names.sort(key=lambda name: (context.root / name).stat().st_size, reverse=True)
    reports = context.log_dir / "pytest"
    shutil.rmtree(reports, ignore_errors=True)
    reports.mkdir()
    tests: dict[str, str] = {}
    broken: list[str] = []
    guard = threading.Lock()

    def run_one(name: str) -> None:
        report = reports / f"{names.index(name)}.json"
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
        with guard:
            tests.update(found)
            if done.returncode != 0 or not set(found.values()) <= {collect.PASSED, collect.SKIPPED}:
                broken.append(f"{name} (no end)" if places else name)
            with (context.log_dir / "test-python.log").open("ab") as handle:
                handle.write(f"== {name}\n".encode() + output.read_bytes() + places + b"\n")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(run_one, names))
    if broken:
        return Outcome(FAILED, f"failed: {', '.join(sorted(broken))}", tests)
    return judge_files(context, PYTHON, Outcome(PASSED, tests=tests))


def step_test_docs_rust(context: Context) -> Outcome:
    args = ["cargo", "test", "--workspace", "--doc", "--locked", "--offline", "--quiet"]
    return command(context, "test-rust-docs", args)


def step_test_browser(context: Context) -> Outcome:
    report = context.log_dir / "playwright.json"
    report.unlink(missing_ok=True)
    os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"] = str(report)
    playwright = [node_bin(context, "playwright"), "test", "--reporter=json"]
    config = str(context.root / "apps" / "web" / "playwright.config.ts")
    outcome = command(context, "test-browser", [*playwright, "-c", config])
    if report.is_file():
        outcome.tests = collect.playwright_results(context.root, report, "apps/web/e2e")
    return judged(outcome, [])


def step_demo(context: Context) -> Outcome:
    script = context.root / "scripts" / "demo.sh"
    return command(context, "demo", ["bash", str(script), "--blocked-network"])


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
    Step("test-rust", step_test_rust, needs=("build-rust",), language=RUST),
    Step(
        "frozen-suite",
        step_frozen,
        applies=arrives_with("M0.5", "evals/frozen", "frozen suite"),
    ),
    Step(
        "prompt-budget",
        step_prompt_budget,
        applies=arrives_with("M1.5", "packages/tools/src/prompt-budget-cli.ts", "direct tool"),
    ),
    Step("test-typescript", step_test_typescript, needs=("build-rust",), language=SCRIPT),
    Step("test-python", step_test_python, needs=("build-rust",), language=PYTHON),
    Step("test-rust-docs", step_test_docs_rust, needs=("test-rust",), full_only=True),
    Step(
        "test-browser",
        step_test_browser,
        needs=("build-rust", "test-typescript"),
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
)
