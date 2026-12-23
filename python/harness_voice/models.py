"""A model that the owner has installed and named: where it lies, under which license, and which
content it has. Nothing here gets a model from anywhere."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_voice.errors import VoiceFailure

NOT_THERE: Final = "the model is not there"
type Stamp = tuple[tuple[str, int, int, int, int], ...]
# A model has a size of gigabytes, so it is read again only when one of its files has changed.
_seen: dict[str, tuple[Stamp, str]] = {}


@dataclass(frozen=True, slots=True)
class Model:
    path: str
    sha256: str = ""
    license: str = ""

    def missing(self) -> str:
        """Why it cannot be used, or "". A model with another content than the owner named is a
        refusal and no reason to take the next one."""
        place = Path(self.path)
        if not place.is_absolute() or not place.exists():
            return NOT_THERE
        if self.sha256 and digest_of(place) != self.sha256.lower():
            raise VoiceFailure("ERR_VOICE_MODEL", "the model has another sha256 than config names")
        return ""


def _files(place: Path) -> list[Path]:
    if place.is_file():
        return [place]
    return sorted(path for path in place.rglob("*") if path.is_file())


def digest_of(place: Path) -> str:
    """Of a file its SHA-256, as `shasum -a 256` says it. Of a folder the SHA-256 of one line for
    each file: its digest, two spaces, its name below the folder."""
    files = _files(place)
    stats = [path.stat() for path in files]
    stamp = tuple(
        (str(path), stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
        for path, stat in zip(files, stats, strict=True)
    )
    known = _seen.get(str(place))
    if known is not None and known[0] == stamp:
        return known[1]
    if place.is_file():
        found = _of_file(place)
    else:
        lines = (f"{_of_file(path)}  {path.relative_to(place)}\n" for path in files)
        found = hashlib.sha256("".join(lines).encode()).hexdigest()
    _seen[str(place)] = (stamp, found)
    return found


def _of_file(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()
