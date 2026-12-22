#!/usr/bin/env python3
"""Block secrets, personal paths and personal data (plan §0 rule 7, §16.1).

The words that identify the person at the keyboard are read from the machine at run time and are
never written into the repository. A finding prints the rule and the place, not the secret itself.
"""

from __future__ import annotations

import argparse
import getpass
import math
import re
import socket
import subprocess
import sys
import tomllib
import unicodedata
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from fnmatch import fnmatch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.repo import (
    DEFAULT_ROOT,
    CheckError,
    read_text,
    staged_files,
    tracked_and_new_files,
)

SECRET_RULES: dict[str, re.Pattern[str]] = {
    "private-key": re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----"),
    "aws-access-key": re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    "github-token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})"),
    "gitlab-token": re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}"),
    "slack-token": re.compile(r"\bxox[abeprs]-[A-Za-z0-9-]{10,}"),
    "anthropic-key": re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}"),
    "openai-key": re.compile(r"\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}"),
    "google-api-key": re.compile(r"\bAIza[0-9A-Za-z_-]{35}"),
    "npm-token": re.compile(r"\bnpm_[A-Za-z0-9]{36}\b"),
    "huggingface-token": re.compile(r"\bhf_[A-Za-z0-9]{30,}"),
    "stripe-key": re.compile(r"\b[rs]k_live_[A-Za-z0-9]{20,}"),
    "json-web-token": re.compile(
        r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    ),
    "basic-auth-url": re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s/:@\"'`<>{}$]+:[^\s/@\"'`<>{}$]{3,}@"),
}
ASSIGNED_SECRET = re.compile(
    r"(?i)(?:api[_-]?key|secret|passw(?:or)?d|auth[_-]?token|access[_-]?token|bearer|"
    r"client[_-]?secret)[\"']?\s*[:=]\s*[\"']([A-Za-z0-9+/_\-=.]{20,})[\"']"
)
HOME_PATH = re.compile(r"(?:/Users/|/home/|[A-Za-z]:\\{1,2}Users\\{1,2})([A-Za-z0-9._-]+)")
EMAIL = re.compile(
    r"(?<![\w.+-])[A-Za-z0-9][\w.+-]*@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}|localhost)\b"
)
PHONE = re.compile(r"(?<![\w.+/-])\+(?:[0-9][ ().-]?){9,14}[0-9](?![\w.-])")
# Ranges that no real subscriber has: +1 555 01xx (US fiction) and all-zero examples.
FICTIONAL_PHONE = re.compile(r"^\+(?:1\d{3}55501\d\d|1555\d{7}|0+|(\d{1,3})0{7,})$")
PRIVATE_FILE = re.compile(r"(?:^|/)[^/]*\.local\.md$|(?:^|/)\.env(?:\.(?!example$)[^/]+)?$")


@dataclass(frozen=True)
class Finding:
    rule: str
    path: str
    line: int
    hint: str

    def render(self) -> str:
        place = f"{self.path}:{self.line}" if self.line else self.path
        return f"{place}: {self.rule}: {self.hint}"


@dataclass(frozen=True)
class Policy:
    placeholder_users: frozenset[str]
    mail_domains: tuple[str, ...]
    allow: tuple[tuple[str, str], ...]

    @staticmethod
    def load(path: Path) -> Policy:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        allow: list[tuple[str, str]] = []
        for entry in data.get("allow", []):
            if not str(entry.get("reason", "")).strip():
                raise CheckError(f"{path}: every [[allow]] entry needs a reason")
            allow.append((entry["rule"], entry["path"]))
        return Policy(
            frozenset(name.lower() for name in data.get("placeholder_users", [])),
            tuple(domain.lower() for domain in data.get("allowed_mail_domains", [])),
            tuple(allow),
        )

    def allows(self, finding: Finding) -> bool:
        return any(
            finding.rule == rule and matches_glob(finding.path, pattern)
            for rule, pattern in self.allow
        )

    def mail_allowed(self, domain: str) -> bool:
        lowered = domain.lower()
        return any(lowered == item or lowered.endswith("." + item) for item in self.mail_domains)


@dataclass
class OwnerWords:
    """Words that identify the current user. Kept in memory only."""

    words: dict[str, str] = field(default_factory=dict)

    @staticmethod
    def from_machine() -> OwnerWords:
        found: dict[str, str] = {}
        common = {"root", "runner", "user", "admin", "ubuntu", "vscode", "build", "harness-build"}

        def add(word: str, kind: str) -> None:
            cleaned = fold(word.strip())
            if len(cleaned) >= 5 and cleaned not in common:
                found.setdefault(cleaned, kind)

        add(getpass.getuser(), "login name")
        add(Path.home().name, "home folder name")
        add(socket.gethostname().split(".")[0], "computer name")
        for key, kind in (("user.email", "mail address"), ("user.name", "full name")):
            result = subprocess.run(
                ["git", "config", "--global", "--get", key],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode == 0:
                add(result.stdout, kind)
        return OwnerWords(found)

    def hits(self, folded_line: str) -> Iterator[str]:
        for word, kind in self.words.items():
            if re.search(rf"(?<![\w]){re.escape(word)}(?![\w])", folded_line):
                yield kind


def fold(text: str) -> str:
    """Case and accent folding, so that Greek and Latin spellings of a name both match."""
    decomposed = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return unicodedata.normalize("NFC", stripped.casefold().replace("ς", "σ"))


def matches_glob(path: str, pattern: str) -> bool:
    if fnmatch(path, pattern):
        return True
    return pattern.startswith("**/") and fnmatch(path, pattern[3:])


def entropy(value: str) -> float:
    counts = {ch: value.count(ch) for ch in set(value)}
    return -sum(n / len(value) * math.log2(n / len(value)) for n in counts.values())


def looks_random(value: str) -> bool:
    has_mix = bool(re.search(r"[A-Za-z]", value)) and bool(re.search(r"[0-9]", value))
    return (
        has_mix and entropy(value) >= 3.6 and not re.fullmatch(r"[a-z]+(?:[-_.][a-z0-9]+)+", value)
    )


def scan_line(
    path: str, number: int, line: str, policy: Policy, owner: OwnerWords
) -> list[Finding]:
    findings = [
        Finding(rule, path, number, "looks like a secret; remove it and revoke it")
        for rule, pattern in SECRET_RULES.items()
        if pattern.search(line)
    ]
    for match in ASSIGNED_SECRET.finditer(line):
        if looks_random(match.group(1)):
            findings.append(
                Finding("assigned-secret", path, number, "random value in a secret field")
            )
    for match in HOME_PATH.finditer(line):
        if match.group(1).lower().rstrip(".") not in policy.placeholder_users:
            findings.append(
                Finding("home-path", path, number, "path inside a person's home folder")
            )
    for match in EMAIL.finditer(line):
        if not policy.mail_allowed(match.group(1)):
            findings.append(
                Finding("email", path, number, "mail address outside the example domains")
            )
    for match in PHONE.finditer(line):
        digits = "+" + re.sub(r"\D", "", match.group(0))
        if not FICTIONAL_PHONE.match(digits):
            findings.append(Finding("phone", path, number, "phone number that could be real"))
    findings.extend(
        Finding("owner-data", path, number, f"contains the {kind} of the person on this computer")
        for kind in owner.hits(fold(line))
    )
    return findings


def scan_text(path: str, text: str, policy: Policy, owner: OwnerWords) -> list[Finding]:
    findings: list[Finding] = []
    for number, line in enumerate(text.splitlines(), start=1):
        findings.extend(scan_line(path, number, line, policy, owner))
    return [item for item in findings if not policy.allows(item)]


def scan_files(
    root: Path, names: Iterable[str], policy: Policy, owner: OwnerWords
) -> list[Finding]:
    findings: list[Finding] = []
    for name in names:
        if PRIVATE_FILE.search(name):
            findings.append(Finding("private-file", name, 0, "this file must never be committed"))
        path = root / name
        findings.extend(scan_text(name, name, policy, owner))
        if path.is_symlink():
            if not path.resolve().is_relative_to(root.resolve()):
                findings.append(Finding("outside-link", name, 0, "link leaves the repository"))
            continue
        text = read_text(path)
        if text is not None:
            findings.extend(scan_text(name, text, policy, owner))
    return [item for item in findings if not policy.allows(item)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--staged", action="store_true", help="look only at staged files")
    parser.add_argument("--stdin", action="store_true", help="scan standard input as one text")
    parser.add_argument("paths", nargs="*", help="paths relative to the root")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        policy = Policy.load(options.policy or root / "policy" / "private-scan.toml")
        owner = OwnerWords.from_machine()
        if options.stdin:
            findings = scan_text("<stdin>", sys.stdin.read(), policy, owner)
            count = 1
        else:
            names = options.paths or (
                staged_files(root) if options.staged else tracked_and_new_files(root)
            )
            findings = scan_files(root, names, policy, owner)
            count = len(names)
    except (CheckError, OSError, tomllib.TOMLDecodeError) as error:
        print(f"scan_private: could not run: {error}", file=sys.stderr)
        return 2
    for finding in findings:
        print(finding.render())
    print(f"scan_private: {len(findings)} finding(s) in {count} file(s)", file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
