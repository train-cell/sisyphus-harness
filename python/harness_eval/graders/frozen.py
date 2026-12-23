"""The frozen suite: evals/frozen with FROZEN.sha256 over every file, in sorted order.

The list is written as `<sha256>  <path>` lines, as sha256sum writes them. Verify reports
every changed, missing or added file, and everything that is not a plain file of its owner (MARKS).
Freeze rewrites the list only when the caller says it changes the frozen suite on purpose.
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path

LIST_NAME = "FROZEN.sha256"
LINE = re.compile(r"^([0-9a-f]{64})  (\S.*)$")
MARKS = ("link", "empty folder", "not a plain file", "executable", "writable by others")
CONFIRM = "--i-am-changing-the-frozen-suite"


class FrozenError(ValueError):
    """The frozen suite cannot be read or written. The message starts with a stable code."""


def suite_folder(root: Path) -> Path:
    return root / "evals" / "frozen"


def _checked_folder(root: Path) -> Path:
    """The folder of the suite. A link on the way there could show another suite."""
    folder = suite_folder(root)
    for path in (folder.parent, folder, folder / LIST_NAME):
        if path.is_symlink():
            raise FrozenError(f"ERR_FROZEN_LINK: {path} is a link")
    if not folder.is_dir():
        raise FrozenError(f"ERR_FROZEN_MISSING: no folder {folder}")
    return folder


def _entries(folder: Path) -> dict[str, str]:
    """Digest per file below folder, or a word of MARKS and a colon for what may not be there."""
    entries: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(folder, followlinks=False):
        here = Path(dirpath)
        for name in [*dirnames, *filenames]:
            full = here / name
            rel = full.relative_to(folder).as_posix()
            if full.is_symlink():
                entries[rel] = "link"
            elif name in dirnames:
                if not any(full.iterdir()):
                    entries[rel] = "empty folder"
            elif not full.is_file():
                entries[rel] = "not a plain file"
            elif rel != LIST_NAME:
                entries[rel] = _file_entry(full)
    return entries


def _file_entry(path: Path) -> str:
    mode = path.stat().st_mode
    if mode & 0o111:
        return "executable"
    if mode & 0o022:
        return "writable by others"
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(root: Path, confirm: bool) -> None:
    """Write FROZEN.sha256 for every file of the suite. Refused unless confirm is True."""
    if not confirm:
        raise FrozenError(f"ERR_FROZEN_CONFIRM_REQUIRED: freezing needs {CONFIRM}")
    folder = _checked_folder(root)
    entries = _entries(folder)
    refused = [f"{value}: {rel}" for rel, value in entries.items() if value in MARKS]
    if refused:
        raise FrozenError(f"ERR_FROZEN_KIND: {'; '.join(sorted(refused))}")
    lines = [f"{entries[rel]}  {rel}" for rel in sorted(entries)]
    target = folder / LIST_NAME
    temp = folder / (LIST_NAME + ".tmp")
    temp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    temp.replace(target)


def verify_frozen(root: Path) -> list[str]:
    """Every way in which the suite differs from its list. An empty list means it is intact."""
    folder = _checked_folder(root)
    listing = folder / LIST_NAME
    if not listing.is_file():
        return [f"no {LIST_NAME} list in {folder}"]
    text = listing.read_text(encoding="utf-8")
    problems: list[str] = []
    listed: dict[str, str] = {}
    paths: list[str] = []
    if text and not text.endswith("\n"):
        problems.append("malformed: the list does not end with a newline")
    for number, line in enumerate(text.splitlines(), start=1):
        found = LINE.fullmatch(line)
        if found is None:
            problems.append(f"malformed line {number} in {LIST_NAME}")
            continue
        digest, rel = found.groups()
        if rel in listed:
            problems.append(f"duplicate entry: {rel}")
            continue
        listed[rel] = digest
        paths.append(rel)
    if paths != sorted(paths):
        problems.append(f"{LIST_NAME} is not sorted by path")
    actual = _entries(folder)
    for rel in sorted(set(listed) | set(actual)):
        if actual.get(rel) in MARKS:
            problems.append(f"{actual[rel]}: {rel}")
        elif rel not in actual:
            problems.append(f"missing: {rel}")
        elif rel not in listed:
            problems.append(f"added: {rel}")
        elif actual[rel] != listed[rel]:
            problems.append(f"changed: {rel}")
    return problems
