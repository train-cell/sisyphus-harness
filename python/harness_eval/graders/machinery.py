"""Refuses new code that could reach the judge: the test machinery, the process, files, or itself.

The judged code runs next to the tests, so the check reads its syntax and not its words: it lists
what plain code may use and refuses the rest. A name that is built at run time does not help an
answer, because the ways to look something up by name are not on the list either. What the start
state already used stays allowed, as often as it was there. The runners are the second layer.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from pathlib import Path

from harness_eval.graders import machinery_python, machinery_rust, machinery_typescript
from harness_eval.graders.model import FAIL, PASS, UNREADABLE, Change, CheckResult, Use
from harness_eval.stub_audit import language_of

NAME = "test-machinery"
SHOWN = 6
Reader = Callable[[bytes, str, Path], list[Use]]
READERS: dict[str, Reader] = {
    "python": machinery_python.uses,
    "typescript": machinery_typescript.uses,
    "tsx": machinery_typescript.uses,
    "rust": machinery_rust.uses,
}


def new_uses(before: list[Use], after: list[Use]) -> list[Use]:
    """The uses that the start state did not have, or had less often."""
    known = Counter(item.key for item in before)
    found = []
    for item in after:
        if known[item.key] > 0:
            known[item.key] -= 1
        else:
            found.append(item)
    return found


def machinery_check(
    start_root: Path, code_language: str, folder: Path, changes: tuple[Change, ...]
) -> CheckResult:
    """Reads every changed code file of the answer. `folder` is the workspace of the arm."""
    if code_language == "none":
        return CheckResult(NAME, PASS, "no code, so no machinery check")
    findings: list[str] = []
    checked = 0
    for change in changes:
        language = language_of(change.path)
        if change.kind in ("deleted", *UNREADABLE) or language is None:
            continue
        checked += 1
        start_file = start_root / change.path
        read = READERS[language]
        before = (
            read(start_file.read_bytes(), change.path, start_root) if start_file.is_file() else []
        )
        after = read((folder / change.path).read_bytes(), change.path, folder)
        findings += [
            f"{change.path}:{item.line}: {item.message}" for item in new_uses(before, after)
        ]
    if findings:
        return CheckResult(NAME, FAIL, "; ".join(findings[:SHOWN]))
    return CheckResult(NAME, PASS, f"{checked} changed code file(s) checked")
