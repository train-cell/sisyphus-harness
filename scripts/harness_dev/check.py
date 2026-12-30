"""The one check command (plan §19.3). Started by `scripts/check.sh`.

Modes: the default runs every static check and every test. `--changed` limits languages and scans
to what differs from main; it is a quick look, not proof. `--full` adds the slow parts (browser
tests, documentation tests, the offline demo) and the plan trace. Each step reports passed, failed
or not-applicable with a reason.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections.abc import Iterable
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harness_dev.repo import (
    DEFAULT_ROOT,
    CheckError,
    changed_files,
    code_tree,
    git,
    has_uncommitted_changes,
)
from harness_dev.results import NETWORK_CLOSED, NO_NETWORK, RESULT_FILE
from harness_dev.rust_places import left_out_in
from harness_dev.second_look import SecondLook, look_again
from harness_dev.steps import (
    FAILED,
    NOT_APPLICABLE,
    PASSED,
    PYTHON,
    RUST,
    SCRIPT,
    STEPS,
    Context,
    Outcome,
    Step,
    command,
    python,
    replaced,
)

EVERY = {RUST, SCRIPT, PYTHON}
NETWORK_PROBE = [sys.executable, "-I", str(Path(__file__).with_name("network_probe.py"))]
# Where a change can do harm. The first match counts; an unknown place can break everything.
PLACES: tuple[tuple[str, set[str]], ...] = (
    ("docs/guides/check/", {PYTHON}),
    ("docs/", set()),
    ("crates/", {RUST}),
    ("apps/desktop/", {RUST, SCRIPT}),
    ("apps/", {SCRIPT}),
    ("packages/", {SCRIPT}),
    ("python/", {PYTHON}),
    # The repository tests, written in Python, read these.
    (".github/", {PYTHON}),
    ("reuse/", {PYTHON}),
)
ROOT_FILES = {
    "Cargo.toml": {RUST},
    "Cargo.lock": {RUST},
    "clippy.toml": {RUST},
    "rustfmt.toml": {RUST},
    "package.json": {SCRIPT},
    "pnpm-lock.yaml": {SCRIPT},
    "pnpm-workspace.yaml": {SCRIPT},
    "tsconfig.json": {SCRIPT},
    "tsconfig.base.json": {SCRIPT},
    "vitest.config.cts": {SCRIPT},
    "biome.json": {SCRIPT},
    "pyproject.toml": {PYTHON},
    "uv.lock": {PYTHON},
    "conftest.py": {PYTHON},
    "LICENSE": {PYTHON},
}


def languages_of(names: Iterable[str]) -> set[str]:
    found: set[str] = set()
    for name in names:
        found |= languages_of_one(name)
    return found


def languages_of_one(name: str) -> set[str]:
    for folder, languages in PLACES:
        if name.startswith(folder):
            return languages
    if "/" not in name and name.endswith(".md"):
        return {PYTHON}
    return ROOT_FILES.get(name, EVERY)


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
        for log in (f"{step.name}.log", f"{step.name}.again.log"):
            (context.log_dir / log).unlink(missing_ok=True)
        try:
            reason = why_skipped(step, context)
            outcome = Outcome(NOT_APPLICABLE, reason) if reason else step.run(context)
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


def tree_of(root: Path) -> str:
    """The digest of the checked files; a folder without git has none, so nobody can rely on it."""
    try:
        return code_tree(root)
    except CheckError:
        return "none"


def write_report(
    context: Context,
    finished: dict[str, tuple[Outcome, float]],
    ok: bool,
    tree: str,
    looks: list[SecondLook],
) -> None:
    tests: dict[str, str] = {}
    for outcome, _seconds in finished.values():
        tests.update(outcome.tests)
    try:
        commit = git(context.root, "rev-parse", "HEAD").strip()
        dirty = has_uncommitted_changes(context.root)
    except CheckError:
        commit, dirty = "none", True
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
        "second_look": looks,
    }
    # Escaped text: a test title may hold half a character, which no file encoding can store.
    text = json.dumps(report, indent=1)
    report_path(context.root, context.mode).write_text(text, encoding="utf-8")


def report_path(root: Path, mode: str) -> Path:
    return (root / RESULT_FILE).with_name(f"last-{mode}.json")


def choose_steps(only: str | None) -> list[Step]:
    if not only:
        return list(STEPS)
    wanted = set(only.split(","))
    unknown = wanted - {step.name for step in STEPS}
    if unknown:
        raise CheckError(f"unknown step: {', '.join(sorted(unknown))}")
    return [step for step in STEPS if step.name in wanted]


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
    try:
        steps = choose_steps(options.only)
    except CheckError as error:
        print(f"check: {error}", file=sys.stderr)
        return 2
    closed = os.environ.get("HARNESS_NO_NETWORK") == "1"
    if closed and options.full and any(step.name == "test-browser" for step in steps):
        # They start the Chromium by themselves, without the door that keeps it from the network.
        print(
            "check: test-browser cannot run without a network, its Chromium is outside of the wall"
        )
        return 2
    root = options.root.resolve()
    mode = "full" if options.full else "changed" if options.changed else "default"
    changed = changed_files(root) if options.changed else []
    languages = languages_of(changed) if options.changed else set(EVERY)
    # A run with chosen steps is never the proof of a whole run, whatever its mode.
    label = "partial" if options.only else mode
    if options.only and closed:
        label = NO_NETWORK  # `scripts/no-network.sh` says so, and the gates ask for this run.
    log_dir = report_path(root, label).parent
    # The landing of a gate runs both. The logs of the full check must still be there afterwards.
    log_dir = log_dir / NO_NETWORK if label == NO_NETWORK else log_dir
    log_dir.mkdir(parents=True, exist_ok=True)
    context = Context(root, mode, languages, changed, log_dir)
    # Whatever happens now, no older report may pass for the result of this run.
    report_path(root, label).unlink(missing_ok=True)
    started, before = time.monotonic(), tree_of(root)
    finished: dict[str, tuple[Outcome, float]] = {}
    if label == NO_NETWORK:
        # Anybody can set the variable, so the wall itself is tried. Without it no test runs.
        (log_dir / f"{NETWORK_CLOSED}.log").unlink(missing_ok=True)
        wall = command(context, NETWORK_CLOSED, NETWORK_PROBE)
        finished[NETWORK_CLOSED] = (wall, 0.0)
        print(f"{wall.status:<15}{NETWORK_CLOSED}  {wall.note}")
        steps = steps if wall.status == PASSED else []
    finished |= run_steps(steps, context)
    looks = look_again(context, finished)
    for look in looks:
        step, words = look["step"], "passed" if look["passed"] else "failed again"
        print(f"second look    {step:<18}{look['file']} {words}")
    if options.full or label == NO_NETWORK:
        others = [] if tree_of(root) == before else ["files changed while the check ran"]
        others += replaced(context)
        note = "; ".join(others)
        finished["same-files"] = (Outcome(FAILED if others else PASSED, note), 0.0)
        print(f"{finished['same-files'][0].status:<15}same-files  {note}")
    failed = [name for name, (outcome, _s) in finished.items() if outcome.status == FAILED]
    context.mode = label
    write_report(context, finished, not failed, before, looks)
    if options.full and not options.only:
        # The trace reads the report of this very run, so it comes last.
        (log_dir / "trace.log").unlink(missing_ok=True)
        outcome = command(context, "trace", python("scripts/trace.py", "--root", str(root)))
        finished["trace"] = (outcome, 0.0)
        print(f"{outcome.status:<15}trace  {outcome.note}")
        if outcome.status == FAILED:
            failed.append("trace")
        write_report(context, finished, not failed, before, looks)
    for look in looks:
        for name in look["tests"]:
            print(f"seen twice: {name}")
    return summary(label, finished, failed, time.monotonic() - started)


def summary(
    mode: str, finished: dict[str, tuple[Outcome, float]], failed: list[str], seconds: float
) -> int:
    states = [outcome.status for outcome, _seconds in finished.values()]
    skipped = sorted(
        name
        for outcome, _seconds in finished.values()
        for name, result in outcome.tests.items()
        if result == "skipped"
    )
    print(
        f"check ({mode}): {states.count(PASSED)} passed, {len(failed)} failed, "
        f"{states.count(NOT_APPLICABLE)} not applicable, {len(skipped)} skipped test(s), "
        f"{seconds:.0f}s"
    )
    for name in skipped:
        print(f"skipped: {name}")
    left_out = left_out_in(outcome.note for outcome, _seconds in finished.values())
    if left_out:
        print(f"left out: {'; '.join(left_out)}")
    if failed:
        print(f"failed: {', '.join(failed)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
