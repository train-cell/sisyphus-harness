"""Reading an archive safely: a private copy with its sum, then every member, then the bytes
(plan §16.6, review points 4 to 7).

The sum is made while the archive is copied into a folder of this process, and after that only the
copy is read. Nothing here writes below the installation until the whole copy has been checked. A
link, a path outside the installation, a name that another name means too (case, NFC or NFD, a
file that is a folder of another), a setuid bit, a character that nobody sees, a file with holes or
a size over a limit stops the reading with a code.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import stat
import tarfile
import tempfile
import unicodedata
import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, cast

from contents import VERSION, Refused, forbidden_reason, manifest

# Characters that end a line, turn the text round, are not seen or are no text at all.
UNSEEN = frozenset({"Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp"})
# What a disk of the Mac takes for one part of a path, and what a path inside the installation may
# have below the folder of the person (in bytes).
LONGEST_PART = 255
LONGEST_NAME = 512
# The most that is ever read at once. A header of a tar that wants more is an attack on the memory.
ONE_READ = 1 << 20
# What a tar needs for one file beside its bytes: its headers and the end of its last block.
AROUND_A_FILE = 4096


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
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError as error:
        raise Refused("ERR_SUM", f"{path.name} is no list of sums: name SHA256SUMS") from error
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        digest, _, name = line.partition("  ")
        if len(digest) != 64 or not name:
            raise Refused("ERR_SUM", f"{path.name} line {number} is not `digest  name`")
        sums[name] = digest
    return sums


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
    if not name or name.startswith("/") or "\\" in name:
        return True
    if any(unicodedata.category(letter) in UNSEEN for letter in name):
        return True
    parts = name.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return True
    longest = max(len(part.encode("utf-8")) for part in parts)
    return longest > LONGEST_PART or len(name.encode("utf-8")) > LONGEST_NAME


def _key(name: str) -> str:
    """The name as a file system of the Mac takes it: one form of accents, no capitals. A small
    letter can come with its accents beside it again, so the form is made before and after."""
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", name).casefold())


def _ancestors(key: str) -> set[str]:
    parts = key.split("/")
    return {"/".join(parts[:number]) for number in range(1, len(parts))}


class _Bounded:
    """The unpacked stream of an archive, with an end. Python reads the long name of a file into the
    memory in one piece, however long it says that it is, and unpacks whatever comes."""

    def __init__(self, stream: BinaryIO, most: int) -> None:
        self._stream = stream
        self._left = most

    def _pass(self, count: int) -> None:
        self._left -= max(count, 0)
        if self._left < 0:
            raise Refused("ERR_LIMIT", "the archive unpacks to more than a release may have")

    def read(self, size: int = -1) -> bytes:
        if size < 0 or size > ONE_READ:
            raise Refused("ERR_LIMIT", f"a header of the archive wants {size} bytes at once")
        data = self._stream.read(size)
        self._pass(len(data))
        return data

    def tell(self) -> int:
        return self._stream.tell()

    def seek(self, position: int) -> int:
        self._pass(position - self._stream.tell())
        return self._stream.seek(position)


@contextmanager
def _opened(archive: Path, limits: Limits) -> Iterator[tarfile.TarFile]:
    """The archive, read within the limits. What is no archive, or ends too early, is said so."""
    most = limits.total_bytes + (limits.files + 3) * AROUND_A_FILE + ONE_READ
    try:
        with gzip.open(archive, "rb") as stream:
            bounded = cast(BinaryIO, _Bounded(cast(BinaryIO, stream), most))
            with tarfile.open(fileobj=bounded, mode="r:") as tar:
                yield tar
    except (tarfile.TarError, EOFError, zlib.error, gzip.BadGzipFile, RecursionError) as error:
        raise Refused("ERR_ARCHIVE", f"{archive.name} does not read: {error}") from error


def entries(archive: Path, limits: Limits | None = None) -> list[Entry]:
    """Every file of the archive after the checks. Directories are checked and not listed."""
    limits = limits or default_limits()
    found: list[Entry] = []
    keys: set[str] = set()
    folders: set[str] = set()
    total = members = 0
    with _opened(archive, limits) as tar:
        for member in tar:
            name = member.name
            members += 1
            if members > limits.files:
                raise Refused("ERR_LIMIT", f"more than {limits.files} files and folders")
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
            if member.issparse() or member.size < 0:
                raise Refused("ERR_UNSAFE", f"{name} is a file with holes")
            if key in keys or key in folders or _ancestors(key) & keys:
                raise Refused("ERR_DUPLICATE", f"{name} is another name for a file of the archive")
            keys.add(key)
            folders.update(_ancestors(key))
            if not _top_allowed(name):
                raise Refused("ERR_OUTSIDE", f"{name} lies outside the folders of the program")
            reason = forbidden_reason(name)
            if reason is not None:
                raise Refused("ERR_FORBIDDEN", f"{name}: {reason}")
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
    with _opened(archive, limits) as tar:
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


@dataclass(frozen=True)
class Release:
    """What an archive says about itself, after the checks: its version names a folder, and its
    schema decides whether the ledger of a person is touched."""

    version: str
    platform: str
    program_schema: int


def release_facts(archive: Path) -> Release:
    """The `release.json` of an archive. A word of it that is not what it should be stops here."""
    try:
        facts = json.loads(read_member(archive, "release.json"))
    except (ValueError, RecursionError) as error:
        raise Refused("ERR_RELEASE", "release.json does not read") from error
    if not isinstance(facts, dict):
        raise Refused("ERR_RELEASE", "release.json does not hold the facts of a release")
    version, platform = facts.get("version"), facts.get("platform")
    schema = facts.get("program_schema")
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise Refused("ERR_VERSION", f"the version {version!r} is not N.N.N")
    if not isinstance(platform, str) or not platform:
        raise Refused("ERR_PLATFORM", "the release does not say for which machine it is made")
    if not isinstance(schema, int) or isinstance(schema, bool) or schema < 1:
        raise Refused("ERR_RELEASE", "release.json does not say which ledger the program knows")
    return Release(version, platform, schema)


def extract(archive: Path, dest: Path) -> list[Entry]:
    """Writes the checked files below `dest`, which must not exist yet. One pass, streamed."""
    if dest.exists() or dest.is_symlink():
        raise Refused("ERR_EXISTS", f"{dest} is there already")
    limits = default_limits()
    found = entries(archive, limits)
    wanted = {entry.name: entry for entry in found}
    dest.mkdir(parents=True)
    with _opened(archive, limits) as tar:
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
