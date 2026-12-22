"""The one check command (plan §19.3). Started by `scripts/check.sh`.

Modes: the default runs every static check and every test. `--changed` limits languages and scans
to what differs from main. `--full` adds the slow parts (browser tests, documentation tests, the
offline demo) and the plan trace. Each step reports passed, failed or not-applicable with a reason.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterable
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev import results as collect
from harness_dev.repo import DEFAULT_ROOT, CheckError, changed_files, code_tree, git

PASSED, FAILED, NOT_APPLICABLE = "passed", "failed", "not-applicable"
RUST, SCRIPT, PYTHON = "rust", "typescript", "python"
SUFFIXES = {".rs": RUST, ".ts": SCRIPT, ".tsx": SCRIPT, ".css": SCRIPT, ".py": PYTHON}
# A change in one of these can break every language.
SHARED = ("schemas/", "scripts/", "policy/", "brand.toml", "evals/", "defaults/", "templates/")
SHARED_FILES = {
    "Cargo.toml": RUST,
    "Cargo.lock": RUST,
    "package.json": SCRIPT,
    "pnpm-lock.yaml": SCRIPT,
    "pnpm-workspace.yaml": SCRIPT,
    "pyproject.toml": PYTHON,
    "uv.lock": PYTHON,
}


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


def command(context: Context, name: str, args: list[str], cwd: Path | None = None) -> Outcome:
    log = context.log_dir / f"{name}.log"
    with log.open("ab") as handle:
        handle.write(f"$ {' '.join(args)}\n".encode())
        handle.flush()
        process = subprocess.run(
            args, cwd=cwd or context.root, stdout=handle, stderr=subprocess.STDOUT, check=False
        )
    if process.returncode == 0:
        return Outcome(PASSED)
    return Outcome(FAILED, f"exit code {process.returncode}, see {log}")


def in_order(context: Context, name: str, *commands: list[str]) -> Outcome:
    for args in commands:
        outcome = command(context, name, args)
        if outcome.status != PASSED:
            return outcome
    return Outcome(PASSED)


def python(*args: str) -> list[str]:
    return ["uv", "run", "--frozen", "--offline", "python", *args]


def tool(*args: str) -> list[str]:
    return ["uv", "run", "--frozen", "--offline", *args]


def node_bin(context: Context, name: str) -> str:
    return str(context.root / "node_modules" / ".bin" / name)


# Static steps


def step_format(context: Context) -> Outcome:
    commands: list[list[str]] = []
    if RUST in context.languages:
        commands.append(["cargo", "fmt", "--all", "--check"])
    if PYTHON in context.languages:
        commands.append(tool("ruff", "format", "--check", "."))
    if SCRIPT in context.languages:
        commands.append([node_bin(context, "biome"), "ci", "--error-on-warnings", "."])
    return in_order(context, "format", *commands)


def step_lint_rust(context: Context) -> Outcome:
    args = ["cargo", "clippy", "--workspace", "--all-targets", "--locked", "--offline", "--quiet"]
    return command(context, "lint-rust", [*args, "--", "-D", "warnings"])


def step_lint_python(context: Context) -> Outcome:
    return command(context, "lint-python", tool("ruff", "check", "."))


def step_types_python(context: Context) -> Outcome:
    return command(context, "types-python", tool("mypy", "python", "scripts"))


def step_types_typescript(context: Context) -> Outcome:
    projects = [context.root / "tsconfig.json", context.root / "apps" / "web" / "tsconfig.json"]
    commands = [
        [node_bin(context, "tsc"), "--noEmit", "-p", str(project)]
        for project in projects
        if project.is_file()
    ]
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


def step_public_plan(context: Context) -> Outcome:
    return command(context, "public-plan", python("scripts/public_plan.py", "--check"))


def step_frozen(context: Context) -> Outcome:
    return command(context, "frozen-suite", python("-m", "harness_eval.graders", "verify-frozen"))


def step_prompt_budget(context: Context) -> Outcome:
    script = "packages/tools/src/prompt-budget-cli.ts"
    return command(context, "prompt-budget", ["node", script, "--check"])


# Tests


def rust_programs(context: Context) -> list[tuple[Path, str, Path]]:
    """Build all test programs and return (program, source path, package folder)."""
    log = context.log_dir / "test-rust.log"
    args = ["cargo", "test", "--workspace", "--locked", "--offline", "--no-run"]
    with log.open("ab") as handle:
        built = subprocess.run(
            [*args, "--message-format=json-render-diagnostics"],
            cwd=context.root,
            stdout=subprocess.PIPE,
            stderr=handle,
            check=False,
        )
    if built.returncode != 0:
        raise CheckError(f"Rust tests do not build, see {log}")
    programs: list[tuple[Path, str, Path]] = []
    for line in built.stdout.decode().splitlines():
        message = json.loads(line)
        if message.get("reason") != "compiler-artifact" or not message.get("executable"):
            continue
        if message["profile"]["test"]:
            source = Path(message["target"]["src_path"]).relative_to(context.root).as_posix()
            folder = Path(message["manifest_path"]).parent
            programs.append((Path(message["executable"]), source, folder))
    return programs


def step_test_rust(context: Context) -> Outcome:
    programs = rust_programs(context)
    tests: dict[str, str] = {}
    broken: list[str] = []
    guard = threading.Lock()

    def run_one(item: tuple[Path, str, Path]) -> None:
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
            with (context.log_dir / "test-rust.log").open("a", encoding="utf-8") as handle:
                handle.write(f"== {source}\n{output}\n{done.stderr.decode(errors='replace')}\n")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(run_one, programs))
    if broken:
        return Outcome(FAILED, f"failed: {', '.join(sorted(broken))}", tests)
    return Outcome(PASSED, f"{len(tests)} tests in {len(programs)} programs", tests)


def step_build_kernel(context: Context) -> Outcome:
    args = ["cargo", "build", "--workspace", "--bins", "--locked", "--offline", "--quiet"]
    return command(context, "build-rust", args)


def step_test_typescript(context: Context) -> Outcome:
    report = context.log_dir / "vitest.json"
    report.unlink(missing_ok=True)
    args = [node_bin(context, "vitest"), "run", "--reporter=default", "--reporter=json"]
    outcome = command(context, "test-typescript", [*args, f"--outputFile.json={report}"])
    if report.is_file():
        outcome.tests = collect.vitest_results(context.root, report)
    if outcome.status == PASSED:
        outcome.note = f"{len(outcome.tests)} tests"
    return outcome


def step_test_python(context: Context) -> Outcome:
    report = context.log_dir / "pytest.json"
    report.unlink(missing_ok=True)
    os.environ["HARNESS_PYTEST_RESULTS"] = str(report)
    outcome = command(context, "test-python", tool("pytest"))
    if report.is_file():
        outcome.tests = collect.pytest_results(report)
    if outcome.status == PASSED:
        outcome.note = f"{len(outcome.tests)} tests"
    return outcome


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
    if outcome.status == PASSED:
        outcome.note = f"{len(outcome.tests)} tests"
    return outcome


def step_demo(context: Context) -> Outcome:
    script = context.root / "scripts" / "demo.sh"
    return command(context, "demo", ["bash", str(script), "--blocked-network"])


def needs_path(path: str, reason: str) -> Callable[[Context], str | None]:
    return lambda context: None if (context.root / path).exists() else reason


STEPS = (
    Step("format", step_format),
    Step("codegen", step_codegen),
    Step("licenses", step_licenses),
    Step("private-data", step_private),
    Step("stub-audit", step_stubs),
    Step("public-plan", step_public_plan),
    Step("lint-python", step_lint_python, language=PYTHON),
    Step("types-python", step_types_python, language=PYTHON),
    Step("types-typescript", step_types_typescript, language=SCRIPT),
    Step("lint-rust", step_lint_rust, language=RUST),
    Step("build-rust", step_build_kernel, needs=("lint-rust",)),
    Step("test-rust", step_test_rust, needs=("build-rust",), language=RUST),
    Step(
        "frozen-suite",
        step_frozen,
        applies=needs_path("evals/frozen/FROZEN.sha256", "no frozen suite exists before M0.5"),
    ),
    Step(
        "prompt-budget",
        step_prompt_budget,
        applies=needs_path(
            "packages/tools/src/prompt-budget-cli.ts", "no direct tools exist before M1.5"
        ),
    ),
    Step("test-typescript", step_test_typescript, needs=("build-rust",), language=SCRIPT),
    Step("test-python", step_test_python, needs=("build-rust",), language=PYTHON),
    Step("test-rust-docs", step_test_docs_rust, needs=("test-rust",), full_only=True),
    Step(
        "test-browser",
        step_test_browser,
        needs=("build-rust", "test-typescript"),
        full_only=True,
        applies=needs_path("apps/web/playwright.config.ts", "no web page exists before M2.7"),
    ),
    Step(
        "demo",
        step_demo,
        needs=("build-rust",),
        full_only=True,
        applies=needs_path("scripts/demo.sh", "no demo exists before M0.3"),
    ),
)


def languages_of(names: Iterable[str]) -> set[str]:
    found: set[str] = set()
    for name in names:
        if name.startswith(SHARED):
            return {RUST, SCRIPT, PYTHON}
        if name in SHARED_FILES:
            found.add(SHARED_FILES[name])
        suffix = Path(name).suffix
        if suffix in SUFFIXES:
            found.add(SUFFIXES[suffix])
    return found


def why_skipped(step: Step, context: Context) -> str | None:
    if step.full_only and not context.full:
        return "runs with --full"
    if step.language and step.language not in context.languages:
        return f"no {step.language} change"
    return step.applies(context)


def run_steps(steps: list[Step], context: Context) -> dict[str, tuple[Outcome, float]]:
    chosen = {step.name for step in steps}
    finished: dict[str, tuple[Outcome, float]] = {}
    waiting = list(steps)
    running: dict[Future[tuple[Outcome, float]], Step] = {}

    def execute(step: Step) -> tuple[Outcome, float]:
        started = time.monotonic()
        reason = why_skipped(step, context)
        if reason:
            return Outcome(NOT_APPLICABLE, reason), 0.0
        (context.log_dir / f"{step.name}.log").unlink(missing_ok=True)
        try:
            outcome = step.run(context)
        except (CheckError, OSError, ValueError, KeyError) as error:
            outcome = Outcome(FAILED, f"could not run: {type(error).__name__}: {error}")
        return outcome, time.monotonic() - started

    with ThreadPoolExecutor(max_workers=6) as pool:
        while waiting or running:
            for step in [
                s for s in waiting if all(n in finished or n not in chosen for n in s.needs)
            ]:
                waiting.remove(step)
                running[pool.submit(execute, step)] = step
            done, _ = wait(running, return_when=FIRST_COMPLETED)
            for future in done:
                step = running.pop(future)
                finished[step.name] = future.result()
                outcome, seconds = finished[step.name]
                note = f"  {outcome.note}" if outcome.note else ""
                print(f"{outcome.status:<15}{step.name:<18}{seconds:6.1f}s{note}", flush=True)
    return finished


def write_report(context: Context, finished: dict[str, tuple[Outcome, float]], ok: bool) -> Path:
    tests: dict[str, str] = {}
    for outcome, _seconds in finished.values():
        tests.update(outcome.tests)
    try:
        commit = git(context.root, "rev-parse", "HEAD").strip()
        tree = code_tree(context.root)
        dirty = bool(git(context.root, "status", "--porcelain").strip())
    except CheckError:
        commit, tree, dirty = "none", "none", True
    report = {
        "mode": context.mode,
        "ok": ok,
        "commit": commit,
        "code_tree": tree,
        "dirty": dirty,
        "steps": {
            name: {"status": outcome.status, "note": outcome.note, "seconds": round(seconds, 1)}
            for name, (outcome, seconds) in finished.items()
        },
        "tests": dict(sorted(tests.items())),
    }
    target = context.log_dir / f"last-{context.mode}.json"
    target.write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="scripts/check.sh", description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--changed", action="store_true", help="only what differs from main")
    group.add_argument("--full", action="store_true", help="everything, slow parts included")
    parser.add_argument("--only", help="comma-separated step names")
    parser.add_argument("--list", action="store_true", help="show the steps and stop")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    options = parser.parse_args(argv)
    if options.list:
        print("\n".join(step.name for step in STEPS))
        return 0
    root = options.root.resolve()
    mode = "full" if options.full else "changed" if options.changed else "default"
    steps = list(STEPS)
    if options.only:
        wanted = set(options.only.split(","))
        unknown = wanted - {step.name for step in STEPS}
        if unknown:
            print(f"check: unknown step: {', '.join(sorted(unknown))}", file=sys.stderr)
            return 2
        steps = [step for step in STEPS if step.name in wanted]
        mode = "partial" if not options.full else "full"
    changed = changed_files(root) if mode == "changed" else []
    languages = languages_of(changed) if mode == "changed" else {RUST, SCRIPT, PYTHON}
    log_dir = root / ".cache" / "check"
    log_dir.mkdir(parents=True, exist_ok=True)
    context = Context(root, mode, languages, changed, log_dir)
    if options.only and options.full:
        context.mode = "full"
    started = time.monotonic()
    finished = run_steps(steps, context)
    failed = [name for name, (outcome, _s) in finished.items() if outcome.status == FAILED]
    skipped_tests = sum(
        1 for outcome, _s in finished.values() for r in outcome.tests.values() if r == "skipped"
    )
    if options.only:
        context.mode = "partial"
    write_report(context, finished, not failed)
    if options.full and not options.only:
        # The trace reads the report of this very run, so it comes last.
        outcome = command(context, "trace", python("scripts/trace.py", "--root", str(root)))
        finished["trace"] = (outcome, 0.0)
        print(f"{outcome.status:<15}trace  {outcome.note}")
        if outcome.status == FAILED:
            failed.append("trace")
        write_report(context, finished, not failed)
    passed = sum(1 for outcome, _s in finished.values() if outcome.status == PASSED)
    print(
        f"check ({mode}): {passed} passed, {len(failed)} failed, "
        f"{len(finished) - passed - len(failed)} not applicable, "
        f"{skipped_tests} skipped test(s), {time.monotonic() - started:.0f}s"
    )
    if failed:
        print(f"failed: {', '.join(failed)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
