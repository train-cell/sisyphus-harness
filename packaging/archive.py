"""Reading an archive safely: a private copy with its sum, then every member, then the bytes
(plan §16.6, review points 4 to 7).

The sum is made while the archive is copied into a folder of this process, and after that only the
copy is read. Nothing here writes below the installation until the whole copy has been checked. A
link, a path outside the installation, a name that another name means too (case, NFC or NFD, a
file that is a folder of another), a setuid bit, a control character or a size over a limit stops
the reading with a code.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import stat
import tarfile
import tempfile
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from contents import Refused, forbidden_reason, manifest

VERSION = re.compile(r"\d+\.\d+\.\d+")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


@dataclass(frozen=True)
class Entry:
    name: str
    size: int
    executable: bool


@dataclass(frozen=True)
class Limits:
    files: int
    file_bytes: int
    total_bytes: int
    read_bytes: int = 1 << 20


def default_limits() -> Limits:
    """The limits of the manifest: how many files, how large one file and all of them may be."""
    data = manifest()["limits"]
    return Limits(
        int(data["files"]),
        int(data["file_bytes"]),
        int(data["total_bytes"]),
        int(data["read_bytes"]),
    )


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


@contextmanager
def private_copy(archive: Path, sums: Path) -> Iterator[tuple[Path, str]]:
    """Copies the archive into a private folder and makes its sum while copying. Yields the copy
    and its digest. Everything after this reads the copy only: the original may change now."""
    expected = read_sums(sums).get(archive.name)
    if expected is None:
        raise Refused("ERR_SUM", f"{sums.name} has no line for {archive.name}")
    with tempfile.TemporaryDirectory(prefix="sisy-check-") as scratch:
        copy = Path(scratch) / archive.name
        digest = hashlib.sha256()
        with archive.open("rb") as source, copy.open("wb") as out:
            for block in iter(lambda: source.read(1 << 20), b""):
                digest.update(block)
                out.write(block)
        actual = digest.hexdigest()
        if actual != expected:
            raise Refused("ERR_SUM", f"{archive.name} has digest {actual}, the sums say {expected}")
        yield copy, actual


def _top_allowed(name: str) -> bool:
    contents = manifest()["contents"]
    parts = name.split("/")
    if len(parts) == 1:
        return name in contents["top_files"]
    if "/".join(parts[:2]) in contents["top_subdirs"]:
        return True
    return parts[0] in contents["top_dirs"]


def _unsafe(name: str) -> bool:
    if not name or name.startswith("/") or "\\" in name or CONTROL.search(name):
        return True
    return any(part in ("", ".", "..") for part in name.split("/"))


def _key(name: str) -> str:
    """The name as a file system of the Mac takes it: one form of accents, no capitals."""
    return unicodedata.normalize("NFC", name).casefold()


def _ancestors(key: str) -> set[str]:
    parts = key.split("/")
    return {"/".join(parts[:number]) for number in range(1, len(parts))}


def entries(archive: Path, limits: Limits | None = None) -> list[Entry]:
    """Every file of the archive after the checks. Directories are checked and not listed."""
    limits = limits or default_limits()
    found: list[Entry] = []
    keys: set[str] = set()
    folders: set[str] = set()
    total = 0
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            name = member.name
            if _unsafe(name):
                raise Refused("ERR_UNSAFE", f"{name!r} is not a path inside the installation")
            if member.mode & (stat.S_ISUID | stat.S_ISGID):
                raise Refused("ERR_UNSAFE", f"{name} has a setuid or setgid bit")
            key = _key(name.rstrip("/"))
            if member.isdir():
                if key in keys:
                    raise Refused("ERR_DUPLICATE", f"{name} is a file of the archive too")
                folders.add(key)
                folders.update(_ancestors(key))
                continue
            if member.issym() or member.islnk() or not member.isfile():
                raise Refused("ERR_UNSAFE", f"{name} is a link or a special file")
            if key in keys or key in folders or _ancestors(key) & keys:
                raise Refused("ERR_DUPLICATE", f"{name} is another name for a file of the archive")
            keys.add(key)
            folders.update(_ancestors(key))
            if not _top_allowed(name):
                raise Refused("ERR_OUTSIDE", f"{name} lies outside the folders of the program")
            reason = forbidden_reason(name)
            if reason is not None:
                raise Refused("ERR_FORBIDDEN", f"{name}: {reason}")
            if len(found) + 1 > limits.files:
                raise Refused("ERR_LIMIT", f"more than {limits.files} files")
            if member.size > limits.file_bytes:
                raise Refused("ERR_LIMIT", f"{name} is larger than {limits.file_bytes} bytes")
            total += member.size
            if total > limits.total_bytes:
                raise Refused("ERR_LIMIT", f"the files are larger than {limits.total_bytes} bytes")
            found.append(Entry(name, member.size, bool(member.mode & stat.S_IXUSR)))
    return found


def read_member(archive: Path, name: str, limits: Limits | None = None) -> bytes:
    """The bytes of one member, after the checks of the whole archive. Small members only."""
    limits = limits or default_limits()
    entries(archive, limits)
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            if member.name != name:
                continue
            if member.size > limits.read_bytes:
                raise Refused("ERR_LIMIT", f"{name} is larger than {limits.read_bytes} bytes")
            handle = tar.extractfile(member)
            if handle is None:
                raise Refused("ERR_UNSAFE", f"{name} is not a file")
            return handle.read()
    raise Refused("ERR_MISSING", f"{name} is not in the archive")


def release_version(archive: Path) -> str:
    """The version of the release, when it is N.N.N and nothing else: it names a folder."""
    try:
        version = json.loads(read_member(archive, "release.json"))["version"]
    except (KeyError, TypeError, ValueError) as error:
        raise Refused("ERR_VERSION", "release.json has no version") from error
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise Refused("ERR_VERSION", f"the version {version!r} is not N.N.N")
    return version


def extract(archive: Path, dest: Path) -> list[Entry]:
    """Writes the checked files below `dest`, which must not exist yet. One pass, streamed."""
    if dest.exists() or dest.is_symlink():
        raise Refused("ERR_EXISTS", f"{dest} is there already")
    found = entries(archive)
    wanted = {entry.name: entry for entry in found}
    dest.mkdir(parents=True)
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            entry = wanted.pop(member.name, None)
            if entry is None:
                continue
            source = tar.extractfile(member)
            if source is None:
                raise Refused("ERR_UNSAFE", f"{entry.name} is not a file")
            target = dest / entry.name
            target.parent.mkdir(parents=True, exist_ok=True)
            with source, target.open("wb") as out:
                shutil.copyfileobj(source, out, 1 << 20)
            target.chmod(0o755 if entry.executable else 0o644)
    return found
