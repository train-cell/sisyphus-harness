"""Find the repository root and the files a check has to look at."""

from __future__ import annotations

import codecs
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
# The 32-bit marks come first: a 16-bit mark is the beginning of one of them.
BYTE_ORDER_MARKS = (
    (codecs.BOM_UTF32_LE, "utf-32"),
    (codecs.BOM_UTF32_BE, "utf-32"),
    (codecs.BOM_UTF16_LE, "utf-16"),
    (codecs.BOM_UTF16_BE, "utf-16"),
    (codecs.BOM_UTF8, "utf-8-sig"),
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


def git_bytes(root: Path, *args: str) -> bytes:
    result = subprocess.run(["git", "-C", str(root), *args], capture_output=True, check=False)
    if result.returncode != 0:
        raise CheckError(f"git {' '.join(args)} failed: {result.stderr.decode().strip()}")
    return result.stdout


def committed(root: Path, name: str) -> str | None:
    """Text of a file in the last commit, or None when it is not there."""
    try:
        return git(root, "show", f"HEAD:{name}")
    except CheckError:
        return None


def tracked_and_new_files(root: Path) -> list[str]:
    """Files that are tracked or could be committed: ignored files are left out."""
    listing = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    names = sorted({name for name in listing.split("\0") if name})
    return [name for name in names if (root / name).is_file() or (root / name).is_symlink()]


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


def is_ancestor(root: Path, commit: str) -> bool:
    """True when the last commit is this one or was built on it."""
    command = ["git", "-C", str(root), "merge-base", "--is-ancestor", commit, "HEAD"]
    return subprocess.run(command, capture_output=True, check=False).returncode == 0


def only_records_since(root: Path, commit: str) -> bool:
    """True when the last commit is this one, or differs from it in nothing but records."""
    if not is_ancestor(root, commit):
        return False
    listing = git(root, "diff", "--name-only", "--no-renames", "-z", commit, "HEAD")
    return all(is_record(name) for name in listing.split("\0") if name)


def uncommitted_files(root: Path, records: bool = False) -> list[str]:
    """Files that differ from the last commit. Records are left out, unless the caller wants them.

    A file that git was told not to look at (`git update-index --assume-unchanged`) counts too:
    nobody knows whether it differs.
    """
    listing = git(root, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all")
    names = [entry[3:] for entry in listing.split("\0") if entry]
    marked = [entry for entry in git(root, "ls-files", "-v", "-z").split("\0") if entry]
    names += [entry[2:] for entry in marked if entry[0].islower() or entry[0] == "S"]
    return [name for name in names if records or not is_record(name)]


def has_uncommitted_changes(root: Path) -> bool:
    return bool(uncommitted_files(root))


def decode_text(data: bytes) -> str | None:
    """The text of a file, or None when it is a binary file. A single NUL byte hides no text."""
    for mark, encoding in BYTE_ORDER_MARKS:
        if data.startswith(mark):
            return data.decode(encoding, errors="replace")
    text = data.replace(b"\0", b"").decode("utf-8", errors="replace")
    if b"\0" not in data:
        return text
    odd = sum(ch == "\ufffd" or (ch < " " and ch not in "\t\n\r\f") for ch in text)
    return text if odd * 50 <= len(text) else None


def read_text(path: Path) -> str | None:
    return decode_text(path.read_bytes())
