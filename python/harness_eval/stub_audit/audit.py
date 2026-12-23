"""One entry point for the three languages of the repository."""

from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

from harness_eval.stub_audit import python_rules, rust_rules, typescript_rules
from harness_eval.stub_audit.model import Finding, Source
from harness_eval.stub_audit.tree import TooDeepError

LANGUAGES = {
    ".py": "python",
    ".rs": "rust",
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".tsx": "tsx",
    # JavaScript is a part of what the TSX grammar reads.
    ".js": "tsx",
    ".mjs": "tsx",
    ".cjs": "tsx",
    ".jsx": "tsx",
}
# The words are split so that this file does not report itself.
MARKERS = re.compile(
    r"\b(?:TO" + r"DO|FIX" + r"ME|X" + r"XX|HA" + r"CK)\b|(?i:\bnot\s+(?:yet\s+)?implemented\b)"
    r"|(?i:(?:#|//|/\*|\*)\s*(?:to" + r"do|fix" + r"me)\s*[:(-])"
    r"|(?i:\bplaceholder\s+(?:implementation|for now)\b)|(?i:\bstub(?:bed)?\s+(?:out|for now)\b)"
)


def language_of(path: str) -> str | None:
    return LANGUAGES.get(PurePosixPath(path).suffix.lower())


def is_test_path(path: str) -> bool:
    pure = PurePosixPath(path)
    parts = set(pure.parts)
    return bool(parts & {"test", "tests", "e2e"}) or ".test." in pure.name or ".spec." in pure.name


def audit_source(path: str, source: str) -> list[Finding]:
    language = language_of(path)
    if language is None:
        return []
    file = Source(path, tuple(source.split("\n")), is_test_path(path))
    findings = [
        file.finding(number, "marker", f"unfinished-work marker {match.group(0)!r}")
        for number, line in enumerate(file.lines, start=1)
        for match in [MARKERS.search(line)]
        if match
    ]
    try:
        if language == "python":
            findings += python_rules.check(file, source)
        elif language == "rust":
            findings += rust_rules.check(file, source)
        else:
            findings += typescript_rules.check(file, source, language)
    except TooDeepError as error:
        findings.append(file.finding(1, "syntax", str(error)))
    return sorted(findings, key=lambda item: (item.line, item.rule))


def audit_file(root: Path, path: str) -> list[Finding]:
    return audit_source(path, (root / path).read_text(encoding="utf-8"))
