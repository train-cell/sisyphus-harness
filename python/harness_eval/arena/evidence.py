"""The evidence of an attempt: what the arm printed and left, and what the grader said about it.

`evidence/<attempt>/` holds stdout, stderr, the final text, a copy of the work folder, the output
of the grader and the incidents. The record of the attempt holds one digest over all of it.
"""

from __future__ import annotations

import hashlib
import json
import os
import stat
from pathlib import Path

from harness_eval.arena.cleanup import remove_tree
from harness_eval.graders.workspace import OF_THE_MACHINE

EVIDENCE = "evidence"
WORKSPACE = "workspace"
TRANSCRIPT = "transcript.txt"
INCIDENTS = "incidents.json"
MAX_INCIDENTS = 50
MAX_INCIDENT_LENGTH = 1000


def evidence_folder(out: Path, name: str) -> Path:
    return out / EVIDENCE / name


def fresh_evidence(out: Path, name: str) -> Path:
    """An empty evidence folder. Something that stands there already was not written by us."""
    base, folder = out / EVIDENCE, evidence_folder(out, name)
    if base.is_symlink() or not base.is_dir():
        remove_tree(base)  # an arm put something else there, and a link would lead us away
    remove_tree(folder)
    folder.mkdir(parents=True)
    return folder


def readable(incidents: list[str]) -> list[str]:
    """The incidents as text that every file can hold: a file name may have broken characters, and
    an arm that changes a thousand files must not fill the journal."""
    texts = [
        text.encode("utf-8", "backslashreplace").decode("utf-8")[:MAX_INCIDENT_LENGTH]
        for text in incidents[:MAX_INCIDENTS]
    ]
    if len(incidents) > MAX_INCIDENTS:
        texts.append(f"and {len(incidents) - MAX_INCIDENTS} more")
    return texts


def write_incidents(folder: Path, incidents: list[str]) -> None:
    text = json.dumps(incidents, ensure_ascii=False, indent=2) + "\n"
    (folder / INCIDENTS).write_text(text, encoding="utf-8")


def _given_up(error: OSError) -> None:
    """A folder without rights is one that the arm left so. When the machine gave up, the folder
    would seem empty, and its digest would be that of another content."""
    if error.errno in OF_THE_MACHINE:
        raise error


def tree_digest(root: Path) -> str:
    """SHA-256 over every entry below a folder, sorted by path: its kind, its right to run, its
    length and its content. Times do not count."""
    digest = hashlib.sha256()
    entries: list[tuple[bytes, Path]] = []
    for folder, names, files in os.walk(root, onerror=_given_up, followlinks=False):
        for name in (*names, *files):
            path = Path(folder) / name
            entries.append((os.fsencode(path.relative_to(root)), path))
    for relative, path in sorted(entries):
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            kind, content = b"link", os.fsencode(path.readlink())
        elif stat.S_ISDIR(info.st_mode):
            kind, content = b"folder", b""
        elif stat.S_ISREG(info.st_mode):
            kind = b"program" if info.st_mode & 0o111 else b"file"
            content = path.read_bytes()
        else:
            kind, content = b"special", b""
        digest.update(b"%s\0%s\0%d\0" % (kind, relative, len(content)))
        digest.update(content)
    return digest.hexdigest()
