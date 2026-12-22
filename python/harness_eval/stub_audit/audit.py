"""One entry point for the three languages of the repository."""

from __future__ import annotations

import re
from pathlib import PurePosixPath

from harness_eval.stub_audit import python_rules, tree_rules
from harness_eval.stub_audit.model import Finding

LANGUAGES = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".mts": "typescript",
    ".rs": "rust",
}
# The words are split so that this file does not report itself.
MARKERS = re.compile(
    r"\b(?:TO" + r"DO|FIX" + r"ME|X" + r"XX|HA" + r"CK)\b|(?i:\bnot\s+(?:yet\s+)?implemented\b)"
    r"|(?i:\bplaceholder\s+(?:implementation|for now)\b)|(?i:\bstub(?:bed)?\s+(?:out|for now)\b)"
)


def language_of(path: str) -> str | None:
    return LANGUAGES.get(PurePosixPath(path).suffix)


def is_test_path(path: str) -> bool:
    pure = PurePosixPath(path)
    parts = set(pure.parts)
    return bool(parts & {"test", "tests", "e2e"}) or ".test." in pure.name or ".spec." in pure.name


def audit_source(path: str, source: str, language: str | None = None) -> list[Finding]:
    chosen = language or language_of(path)
    if chosen is None:
        return []
    findings = [
        Finding(path, number, "marker", f"unfinished-work marker {match.group(0)!r}")
        for number, line in enumerate(source.splitlines(), start=1)
        for match in [MARKERS.search(line)]
        if match
    ]
    in_test = is_test_path(path)
    if chosen == "python":
        findings += python_rules.check(path, source, in_test=in_test)
    else:
        findings += tree_rules.check(path, source, chosen, in_test=in_test)
    return sorted(findings, key=lambda item: (item.line, item.rule))


def audit_file(root: str, path: str) -> list[Finding]:
    with open(f"{root}/{path}", encoding="utf-8") as handle:  # noqa: PTH123
        return audit_source(path, handle.read())
