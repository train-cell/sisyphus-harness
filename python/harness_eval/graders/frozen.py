"""The frozen suite: evals/frozen with FROZEN.sha256 over every file, in sorted order.

The list is written as `<sha256>  <path>` lines, as sha256sum writes them. Verify reports every
changed, missing, added, linked or executable file. Freeze rewrites the list only when the caller
says it changes the frozen suite on purpose.
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path

LIST_NAME = "FROZEN.sha256"
LINE = re.compile(r"^([0-9a-f]{64})  (\S.*)$")
CONFIRM = "--i-am-changing-the-frozen-suite"


class FrozenError(ValueError):
    """The frozen suite cannot be read or written. The message starts with a stable code."""


def suite_folder(root: Path) -> Path:
    return root / "evals" / "frozen"


def _entries(folder: Path) -> dict[str, str]:
    """Digest per file below folder, or `link:<target>`; ` exec` marks an executable file."""
    entries: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(folder, followlinks=False):
        here = Path(dirpath)
        for name in [*dirnames, *filenames]:
            full = here / name
            rel = full.relative_to(folder).as_posix()
            if full.is_symlink():
                entries[rel] = "link:" + full.readlink().as_posix()
            elif name in filenames:
                if rel == LIST_NAME:
                    continue
                digest = hashlib.sha256(full.read_bytes()).hexdigest()
                entries[rel] = digest + (" exec" if full.stat().st_mode & 0o111 else "")
    return entries


def freeze(root: Path, confirm: bool) -> None:
    """Write FROZEN.sha256 for every file of the suite. Refused unless confirm is True."""
    if not confirm:
        raise FrozenError(f"ERR_FROZEN_CONFIRM_REQUIRED: freezing needs {CONFIRM}")
    folder = suite_folder(root)
    if not folder.is_dir():
        raise FrozenError(f"ERR_FROZEN_MISSING: no folder {folder}")
    entries = _entries(folder)
    links = [rel for rel, value in entries.items() if value.startswith("link:")]
    if links:
        raise FrozenError(f"ERR_FROZEN_LINK: {', '.join(sorted(links))} are links")
    lines = [f"{entries[rel].split(' ')[0]}  {rel}" for rel in sorted(entries)]
    target = folder / LIST_NAME
    temp = folder / (LIST_NAME + ".tmp")
    temp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    temp.replace(target)


def verify_frozen(root: Path) -> list[str]:
    """Every way in which the suite differs from its list. An empty list means it is intact."""
    folder = suite_folder(root)
    if not folder.is_dir():
        raise FrozenError(f"ERR_FROZEN_MISSING: no folder {folder}")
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
        if rel in actual and actual[rel].startswith("link:"):
            problems.append(f"link: {rel}")
        elif rel not in actual:
            problems.append(f"missing: {rel}")
        elif rel not in listed:
            problems.append(f"added: {rel}")
        elif actual[rel].endswith(" exec"):
            problems.append(f"executable: {rel}")
        elif actual[rel] != listed[rel]:
            problems.append(f"changed: {rel}")
    return problems
