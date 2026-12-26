"""Reading an archive safely: the sum first, then every member, then the bytes (plan §16.6).

Nothing here writes until the whole archive has been checked. A link, a path outside the
installation, a second file of the same name or a test file stops the reading with a code.
"""

from __future__ import annotations

import hashlib
import os
import stat
import tarfile
from dataclasses import dataclass
from pathlib import Path

from contents import Refused, forbidden_reason, manifest


@dataclass(frozen=True)
class Entry:
    name: str
    size: int
    executable: bool


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def read_sums(path: Path) -> dict[str, str]:
    """The file of sums: one line `digest  name` for each archive."""
    sums: dict[str, str] = {}
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        digest, _, name = line.partition("  ")
        if len(digest) != 64 or not name:
            raise Refused("ERR_SUM", f"{path.name} line {number} is not `digest  name`")
        sums[name] = digest
    return sums


def check_sum(archive: Path, sums: Path) -> str:
    """Stops unless the archive has the digest that its own line of the sums file names."""
    expected = read_sums(sums).get(archive.name)
    if expected is None:
        raise Refused("ERR_SUM", f"{sums.name} has no line for {archive.name}")
    actual = sha256_of(archive)
    if actual != expected:
        raise Refused("ERR_SUM", f"{archive.name} has digest {actual}, the sums say {expected}")
    return actual


def _top_allowed(name: str) -> bool:
    contents = manifest()["contents"]
    parts = name.split("/")
    if len(parts) == 1:
        return name in contents["top_files"]
    return parts[0] in contents["top_dirs"]


def _unsafe(name: str) -> bool:
    if not name or name.startswith("/") or "\\" in name:
        return True
    return any(part in ("", "..") for part in name.split("/"))


def entries(archive: Path) -> list[Entry]:
    """Every file of the archive after the checks. Directories are checked and not listed."""
    found: list[Entry] = []
    seen: set[str] = set()
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            name = member.name
            if _unsafe(name):
                raise Refused("ERR_UNSAFE", f"{name!r} is not a path inside the installation")
            if member.isdir():
                continue
            if member.issym() or member.islnk() or not member.isfile():
                raise Refused("ERR_UNSAFE", f"{name} is a link or a special file")
            if name in seen:
                raise Refused("ERR_DUPLICATE", f"{name} is in the archive twice")
            seen.add(name)
            if not _top_allowed(name):
                raise Refused("ERR_OUTSIDE", f"{name} lies outside the folders of the program")
            reason = forbidden_reason(name)
            if reason is not None:
                raise Refused("ERR_FORBIDDEN", f"{name}: {reason}")
            executable = bool(member.mode & stat.S_IXUSR)
            found.append(Entry(name, member.size, executable))
    return found


def read_member(archive: Path, name: str) -> bytes:
    """The bytes of one member, after the checks of the whole archive."""
    entries(archive)
    with tarfile.open(archive, "r:gz") as tar:
        handle = tar.extractfile(tar.getmember(name))
        if handle is None:
            raise Refused("ERR_UNSAFE", f"{name} is not a file")
        return handle.read()


def extract(archive: Path, dest: Path) -> list[Entry]:
    """Writes the checked files below `dest`, which must not exist yet."""
    if dest.exists() or dest.is_symlink():
        raise Refused("ERR_EXISTS", f"{dest} is there already")
    found = entries(archive)
    dest.mkdir(parents=True)
    with tarfile.open(archive, "r:gz") as tar:
        for entry in found:
            target = dest / entry.name
            target.parent.mkdir(parents=True, exist_ok=True)
            source = tar.extractfile(tar.getmember(entry.name))
            if source is None:
                raise Refused("ERR_UNSAFE", f"{entry.name} is not a file")
            with source, target.open("wb") as out:
                out.write(source.read())
            os.chmod(target, 0o755 if entry.executable else 0o644)
    return found
