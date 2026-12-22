"""Find the repository root and the files a check has to look at."""

from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
# Written after a check, about that check. Changing them does not make its results stale.
RECORDS = (
    "docs/trace/",
    "docs/EVIDENCE-LEDGER.md",
    "docs/HANDOFF.md",
    "docs/DECISIONS.md",
    "docs/IMPROVEMENTS.md",
    "docs/FINAL-AUDIT.md",
    "docs/MORNING-REPORT.md",
)


class CheckError(Exception):
    """A check could not run. This is never the same as a check that passed."""


def git(root: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(root), *args], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise CheckError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def tracked_and_new_files(root: Path) -> list[str]:
    """Files that are tracked or could be committed: ignored files are left out."""
    listing = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    names = sorted({name for name in listing.split("\0") if name})
    return [name for name in names if (root / name).is_file() or (root / name).is_symlink()]


def staged_files(root: Path) -> list[str]:
    listing = git(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
    return sorted({name for name in listing.split("\0") if name})


def changed_files(root: Path, base: str = "main") -> list[str]:
    """Files that differ from the merge base with `base`, plus uncommitted and new files."""
    names: set[str] = set()
    try:
        merge_base = git(root, "merge-base", base, "HEAD").strip()
        names.update(git(root, "diff", "--name-only", "-z", merge_base).split("\0"))
    except CheckError:
        names.update(git(root, "ls-files", "-z").split("\0"))
    names.update(git(root, "ls-files", "-z", "--others", "--exclude-standard").split("\0"))
    return sorted(name for name in names if name)


def is_record(name: str) -> bool:
    return name.startswith(RECORDS)


def code_tree(root: Path) -> str:
    """A digest of every file as it is on disk now, records left out.

    It covers uncommitted changes too: results of a repaired copy never count for a broken commit.
    """
    total = hashlib.sha256()
    for name in tracked_and_new_files(root):
        if is_record(name):
            continue
        path = root / name
        link = path.is_symlink()
        content = os.fsencode(path.readlink()) if link else path.read_bytes()
        kind = "link" if link else "program" if os.access(path, os.X_OK) else "file"
        total.update(f"{name}\0{kind}\0{hashlib.sha256(content).hexdigest()}\n".encode())
    return total.hexdigest()


def has_uncommitted_changes(root: Path) -> bool:
    """True when a file differs from the last commit, records left out."""
    listing = git(root, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all")
    return any(entry and not is_record(entry[3:]) for entry in listing.split("\0"))


def read_text(path: Path) -> str | None:
    """Text of a file, or None when the file is binary."""
    data = path.read_bytes()
    if b"\0" in data[:8192]:
        return None
    return data.decode("utf-8", errors="replace")
