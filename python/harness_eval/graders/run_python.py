"""Runs the Python tests of a task. `trusted_unittest.py` is the program that does it."""

from __future__ import annotations

import ast
import json
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import RunnerError, clean_env, run
from harness_eval.graders.run_model import (
    NOT_TRUSTED,
    Order,
    Report,
    checked_report,
    grouped,
    new_name,
    test_files,
)
from harness_eval.graders.trusted_unittest import CANARIES

PROGRAM = Path(__file__).with_name("trusted_unittest.py")


def is_test(rel: str) -> bool:
    return Path(rel).match("test_*.py")


def names(rel: str, text: str) -> set[str]:
    """`Class.method` of every test in the file. A helper or a data file has none."""
    if not is_test(rel):
        return set()
    return {
        f"{node.name}.{item.name}"
        for node in ast.parse(text).body
        if isinstance(node, ast.ClassDef)
        for item in node.body
        if isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef) and item.name.startswith("test")
    }


def assertions(texts: list[str]) -> set[str]:
    """The assertion methods that the tests use, `self.<name>`."""
    return {
        node.attr
        for text in texts
        for node in ast.walk(ast.parse(text))
        if isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "self"
        and (node.attr.startswith("assert") or node.attr == "fail")
    }


def _lay_out(task: TaskSpec, work: Path) -> dict[str, str]:
    """The test modules by their name inside the project. Only other files of the judge, such as
    data of a test, go to the disk: judged code must not find an expected value there."""
    modules: dict[str, str] = {}
    for rel, source in test_files(task).items():
        if is_test(rel):
            modules[rel] = source.read_text(encoding="utf-8")
        else:
            (work / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, work / rel)
    return modules


def _read(report: Path) -> dict[str, Any]:
    """The report is one Python literal, because writing that needs no function of the library."""
    try:
        token, tests, changed, refused = ast.literal_eval(report.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError, SyntaxError, MemoryError, RecursionError) as error:
        raise RunnerError(f"the report cannot be read: {error}") from error
    return checked_report({"token": token, "tests": tests, "changed": changed, "refused": refused})


def run_tests(task: TaskSpec, order: Order) -> Report:
    if not Path(sys.executable).is_file():
        raise RunnerError("the Python interpreter is missing")
    modules = _lay_out(task, order.work)
    used = sorted(assertions(list(modules.values())) | {"fail"})
    unknown = [name for name in used if name not in CANARIES]
    if unknown:
        raise RunnerError(f"no canary for the assertion {', '.join(unknown)}")
    canary_class = new_name("Checks")
    canaries = {f"{canary_class}.{new_name('test_')}": name for name in used}
    report = order.workdir / "report.json"
    plan = {
        "work": str(order.work),
        "scratch": str(order.workdir / "tmp"),
        "report": str(report),
        "modules": modules,
        "canary_class": canary_class,
        "canaries": canaries,
        "word": order.word,
        "token": order.token,
    }
    # `-B` only stops writing. Python would still run a compiled file of its library, and nobody
    # compares those with their source, so it looks for them in a folder where none is.
    compiled = tempfile.mkdtemp(prefix="compiled-", dir=order.workdir)
    ran = run(
        [sys.executable, "-I", "-S", "-B", "-X", f"pycache_prefix={compiled}", str(PROGRAM)],
        order.work,
        order.limit_s,
        clean_env(order.workdir),
        json.dumps(plan),
    )
    if ran.problem:
        return Report(problem=ran.problem)
    if ran.code != 0 or not report.is_file() or not report.stat().st_size:
        return Report(
            problem=f"{NOT_TRUSTED}: the run ended before it reported (exit {ran.code}): "
            f"{ran.text[-600:]}"
        )
    found = _read(report)
    if found["token"] != order.token:
        return Report(problem=f"{NOT_TRUSTED}: the report is not from this run")
    for key, what in (("refused", "tried"), ("changed", "changed")):
        if found[key] != []:
            return Report(problem=f"{NOT_TRUSTED}: the code {what} {found[key]}")
    return Report(grouped(found["tests"]), frozenset(canaries))
