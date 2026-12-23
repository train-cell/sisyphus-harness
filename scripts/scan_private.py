#!/usr/bin/env python3.12
"""Block secrets, personal paths and personal data (plan §0 rule 7, §16.1).

`--staged` reads what will be committed, not the files on disk. A finding prints the rule and the
place, never the secret itself. Exit 0: clean. 1: findings. 2: the scan could not run.
"""

from __future__ import annotations

import argparse
import os
import posixpath
import re
import sys
import tomllib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from harness_dev.owner_words import OwnerWords, fold
from harness_dev.private_rules import (
    home_folders_in,
    mail_domains_in,
    phones_in,
    secrets_in,
)
from harness_dev.repo import (
    DEFAULT_ROOT,
    CheckError,
    decode_text,
    git,
    git_bytes,
    tracked_and_new_files,
)

__all__ = ["Finding", "OwnerWords", "Policy", "fold", "main", "scan_files", "scan_text"]

PRIVATE_FILE = re.compile(
    r"(?i)(?:^|/)(?:[^/]*\.local\.md|\.env(?:\.(?!example$)[^/]+)?|\.envrc|\.netrc|"
    r"id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p12|pfx|jks|keystore))$"
)
LINK, SUBMODULE = "120000", "160000"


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
        return any(domain == item or domain.endswith("." + item) for item in self.mail_domains)


@dataclass(frozen=True)
class Item:
    """One file as it will be judged. `target` is set for a link."""

    name: str
    data: bytes
    target: str | None = None


def matches_glob(path: str, pattern: str) -> bool:
    if fnmatch(path, pattern):
        return True
    return pattern.startswith("**/") and fnmatch(path, pattern[3:])


def findings_in(
    line: str, policy: Policy, owner: OwnerWords, binary: bool
) -> Iterator[tuple[str, str]]:
    for rule in secrets_in(line):
        yield rule, "looks like a secret; remove it and revoke it"
    if any(name not in policy.placeholder_users for name in home_folders_in(line)):
        yield "home-path", "path inside a person's home folder"
    for kind in sorted(owner.hits(line)):
        yield "owner-data", f"contains the {kind} of the person on this computer"
    # In programs and pictures, chance produces digits and signs that look like these two.
    if binary:
        return
    if any(not policy.mail_allowed(domain) for domain in mail_domains_in(line)):
        yield "email", "mail address outside the example domains"
    if any(phones_in(line)):
        yield "phone", "phone number that could be real"


def scan_text(path: str, text: str, policy: Policy, owner: OwnerWords) -> list[Finding]:
    found = [
        Finding(rule, path, number, hint)
        for number, line in enumerate(text.splitlines(), start=1)
        for rule, hint in dict(findings_in(line, policy, owner, binary=False)).items()
    ]
    return [item for item in found if not policy.allows(item)]


def scan_binary(path: str, data: bytes, policy: Policy, owner: OwnerWords) -> list[Finding]:
    """Search the readable parts of a program, picture or database, whatever their encoding."""
    views = [data.decode(name, errors="replace") for name in ("utf-8", "cp1253")]
    views += [data[start:].decode("utf-16-le", errors="replace") for start in (0, 1)]
    found = {
        Finding(rule, path, 0, hint)
        for view in views
        for line in view.splitlines()
        for rule, hint in findings_in(line, policy, owner, binary=True)
    }
    return [item for item in sorted(found, key=lambda f: f.rule) if not policy.allows(item)]


def scan_item(root: Path, item: Item, policy: Policy, owner: OwnerWords) -> list[Finding]:
    found = scan_text(item.name, item.name, policy, owner)
    if PRIVATE_FILE.search(item.name):
        found.append(Finding("private-file", item.name, 0, "this file must never be committed"))
    if item.target is not None:
        found += scan_text(item.name, item.target, policy, owner)
        place = posixpath.normpath(posixpath.join(posixpath.dirname(item.name), item.target))
        inside = place.startswith(f"{root}/") or not place.startswith(("/", ".."))
        if not inside or not (root / item.name).resolve().is_relative_to(root.resolve()):
            found.append(Finding("outside-link", item.name, 0, "link leaves the repository"))
        return [finding for finding in found if not policy.allows(finding)]
    text = decode_text(item.data)
    if text is None:
        return found + scan_binary(item.name, item.data, policy, owner)
    return found + scan_text(item.name, text, policy, owner)


def refuse_inner_repositories(root: Path) -> None:
    """git keeps only the commit of a repository inside this one, so its files stay unread."""
    for entry in git(root, "ls-files", "--stage", "-z").split("\0"):
        head, _, name = entry.partition("\t")
        if head.startswith(f"{SUBMODULE} "):
            raise CheckError(f"{name} is a submodule; its files cannot be checked here")
    # Of one that is not committed, or of a worktree, git names the folder and no file.
    for name in git(root, "ls-files", "--others", "--exclude-standard", "-z").split("\0"):
        if name.endswith("/"):
            raise CheckError(f"{name} is a repository of its own; its files cannot be checked here")


def items_on_disk(root: Path, names: Iterable[str]) -> Iterator[Item]:
    for name in names:
        path = root / name
        if path.is_symlink():
            yield Item(name, b"", os.fspath(path.readlink()))
        else:
            yield Item(name, path.read_bytes())


def staged_items(root: Path) -> Iterator[Item]:
    """The exact content of the next commit. The file on disk can already say something else."""
    listing = git(
        root, "diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=d", "-z"
    )
    parts = iter(listing.split("\0"))
    for head in parts:
        if not head:
            continue
        _old_mode, mode, _old, blob, _status = head.removeprefix(":").split(" ")
        name = next(parts)
        if mode == SUBMODULE:
            raise CheckError(f"{name} is a submodule; its files cannot be checked here")
        data = git_bytes(root, "cat-file", "blob", blob)
        yield Item(name, data, data.decode("utf-8", "replace") if mode == LINK else None)


def scan_files(
    root: Path, names: Iterable[str], policy: Policy, owner: OwnerWords
) -> list[Finding]:
    return [
        found
        for item in items_on_disk(root, names)
        for found in scan_item(root, item, policy, owner)
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--staged", action="store_true", help="look only at what is staged")
    parser.add_argument("--stdin", action="store_true", help="scan standard input as one text")
    parser.add_argument("paths", nargs="*", help="paths relative to the root")
    options = parser.parse_args(argv)
    root = options.root.resolve()
    try:
        policy = Policy.load(options.policy or root / "policy" / "private-scan.toml")
        owner = OwnerWords.from_machine(policy.placeholder_users)
        if options.stdin:
            findings, count = scan_text("<stdin>", sys.stdin.read(), policy, owner), 1
        elif options.staged:
            items = list(staged_items(root))
            findings = [f for item in items for f in scan_item(root, item, policy, owner)]
            count = len(items)
        else:
            if not options.paths:
                refuse_inner_repositories(root)
            names = options.paths or tracked_and_new_files(root)
            if not names:
                raise CheckError(f"found no file in {root}")
            findings, count = scan_files(root, names, policy, owner), len(names)
    except (CheckError, OSError, KeyError, ValueError) as error:
        print(f"scan_private: could not run: {type(error).__name__}: {error}", file=sys.stderr)
        return 2
    for finding in findings:
        print(finding.render())
    print(f"scan_private: {len(findings)} finding(s) in {count} file(s)", file=sys.stderr)
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
