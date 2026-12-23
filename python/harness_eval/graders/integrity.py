"""The judge and the task stay what they were: digests that are compared around every run.

`INSTALLED` is taken when the grader starts, before any judged code runs. A run that changed a file
of the grader or of the task says nothing, so it is an error. A caller that wants to know the same
between two grades compares `scorer_sha256` of the receipts.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterable
from pathlib import Path

from harness_eval import stub_audit
from harness_eval.graders.model import TaskSpec
from harness_eval.graders.processes import RunnerError
from harness_eval.graders.workspace import tree_entries

PACKAGE = Path(__file__).resolve().parent


def digests(files: Iterable[Path]) -> dict[Path, str]:
    return {path: hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(files)}


def grader_files() -> list[Path]:
    """The source of the graders, the helpers that report, and the stub audit."""
    audit = Path(stub_audit.__file__).resolve().parent
    helpers = [path for path in (PACKAGE / "helpers").iterdir() if path.is_file()]
    return [*PACKAGE.glob("*.py"), *helpers, *audit.glob("*.py")]


INSTALLED = digests(grader_files())


def check_installed() -> None:
    """Raises when a file of the grader is not the one that this process started with."""
    now = digests(path for path in INSTALLED if path.is_file())
    changed = sorted(path.name for path, value in INSTALLED.items() if now.get(path) != value)
    if changed:
        raise RunnerError(f"ERR_GRADER_CHANGED: {', '.join(changed)} changed since the start")


def scorer_digest(task: TaskSpec) -> str:
    """One digest of everything that judges this task: the grader and the whole task folder."""
    digest = hashlib.sha256()
    for path, value in INSTALLED.items():
        digest.update(f"{path.parent.name}/{path.name}\0{value}\0".encode())
    for rel, value in sorted(tree_entries(task.root).items()):
        digest.update(f"{rel}\0{value}\0".encode())
    return digest.hexdigest()
