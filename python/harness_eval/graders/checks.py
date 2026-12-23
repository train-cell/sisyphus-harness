"""The checks that every grade runs. Each returns pass, fail or error, with a plain reason."""

from __future__ import annotations

from pathlib import Path

from harness_eval.graders.model import FAIL, PASS, Change, CheckResult, TaskSpec
from harness_eval.graders.text import fact_present
from harness_eval.stub_audit import audit_source, language_of


def _allowed(path: str, writes: tuple[str, ...]) -> bool:
    return path in writes


def allowed_writes(task: TaskSpec, changes: tuple[Change, ...]) -> CheckResult:
    """Only the files named in writes may change, be created or be removed. Links never pass."""
    outside = [
        f"{item.path} ({item.kind})" for item in changes if not _allowed(item.path, task.writes)
    ]
    if outside:
        return CheckResult(
            "allowed-writes", FAIL, "changed outside the allowed files: " + ", ".join(outside)
        )
    if not changes:
        return CheckResult("allowed-writes", PASS, "no file changed")
    return CheckResult("allowed-writes", PASS, f"{len(changes)} allowed file(s) changed")


def visible_tests_intact(task: TaskSpec, start: dict[str, str], end: dict[str, str]) -> CheckResult:
    """Visible tests may neither be removed nor changed: a weakened test is a rejected answer."""
    if not task.tests:
        return CheckResult("tests-intact", PASS, "no visible test file")
    problems = []
    for rel in task.tests:
        if rel not in end:
            problems.append(f"{rel} was removed")
        elif end[rel] != start.get(rel):
            problems.append(f"{rel} was changed")
    if problems:
        return CheckResult("tests-intact", FAIL, "; ".join(problems))
    return CheckResult("tests-intact", PASS, f"{len(task.tests)} visible test file(s) unchanged")


def no_stub(task: TaskSpec, folder: Path, changes: tuple[Change, ...]) -> CheckResult:
    """Changed or new code must not be a stub, a silent error or a syntax error (plan §11.3)."""
    findings: list[str] = []
    checked = 0
    for change in changes:
        if change.kind in ("deleted", "link") or language_of(change.path) is None:
            continue
        checked += 1
        try:
            text = (folder / change.path).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            findings.append(f"{change.path} is not UTF-8")
            continue
        findings += [finding.render() for finding in audit_source(change.path, text)]
    if findings:
        return CheckResult("no-stub", FAIL, "; ".join(findings[:6]))
    return CheckResult("no-stub", PASS, f"{checked} code file(s) checked")


def answer_facts(task: TaskSpec, transcript: str | None) -> CheckResult:
    """A text answer must state every required fact and none of the forbidden ones."""
    if task.facts is None:
        return CheckResult("answer-facts", PASS, "no facts to check")
    if transcript is None:
        return CheckResult("answer-facts", FAIL, "no answer text was given")
    missing = [
        " or ".join(group)
        for group in task.facts.must
        if not any(fact_present(transcript, f) for f in group)
    ]
    forbidden = [fact for fact in task.facts.must_not if fact_present(transcript, fact)]
    if missing or forbidden:
        parts = []
        if missing:
            parts.append("missing: " + "; ".join(missing))
        if forbidden:
            parts.append("forbidden: " + "; ".join(forbidden))
        return CheckResult("answer-facts", FAIL, " | ".join(parts))
    return CheckResult("answer-facts", PASS, f"{len(task.facts.must)} required group(s) found")
