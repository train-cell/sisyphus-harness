"""Two builds of one release, file by file (plan section 16.6: built twice, the bytes are the same,
and any difference is named with its reason).

    python3.12 compare.py FIRST SECOND

Each folder is what `release.py --out` has written. A difference inside the archive is named by the
file that differs. Exit 0 when every difference has a reason, 1 when one has none.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import tarfile
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from archive import sha256_of
from contents import Refused

# What a release is packed from. The archive says what of it was packed.
PARTS = "parts"
PROVENANCE = "provenance.intoto.json"
# The fields that two builds of the same commit may write differently, each with its reason.
REASONS = {
    "predicate.runDetails.metadata.finishedOn": "it says when the build ended",
}
IMAGE = "it has the time in it at which it was made, and the files in it are the same"
SUM_OF_THE_IMAGE = "it names the sum of the image"
ABSENT = "(not there)"


@dataclass(frozen=True)
class Difference:
    name: str
    what: str
    reason: str | None = None

    def __str__(self) -> str:
        why = f"reason: {self.reason}" if self.reason else "NO REASON KNOWN"
        return f"{self.name}: {self.what}; {why}"


def compare(first: Path, second: Path) -> list[Difference]:
    """Every difference between the two folders, sorted by the name of the file."""
    one, other = _files(first), _files(second)
    found: list[Difference] = []
    for name in sorted({*one, *other}):
        if name not in one or name not in other:
            found.append(Difference(name, f"only in the {'first' if name in one else 'second'}"))
        elif sha256_of(one[name]) != sha256_of(other[name]):
            found += _inside(name, one[name], other[name])
    has_same_image = any(difference.reason == IMAGE for difference in found)
    return [_sum_of_the_image(one, other, item) if has_same_image else item for item in found]


def _files(folder: Path) -> dict[str, Path]:
    if not (folder / "SHA256SUMS").is_file():
        raise Refused("ERR_ARGS", f"{folder} holds no release: name what release.py has written")
    return {
        path.relative_to(folder).as_posix(): path
        for path in folder.rglob("*")
        if path.is_file() and path.relative_to(folder).parts[0] != PARTS
    }


def _inside(name: str, one: Path, other: Path) -> Iterator[Difference]:
    if name.endswith(".tar.gz"):
        yield from _members(name, _contents(one), _contents(other))
    elif name.endswith(".dmg"):
        yield from _images(name, one, other)
    elif name == PROVENANCE:
        yield from _fields(name, one, other)
    else:
        yield Difference(name, "other bytes")


Contents = dict[str, dict[str, Any]]


def _members(name: str, before: Contents, after: Contents) -> Iterator[Difference]:
    named = list(_files_inside(name, before, after))
    yield from named
    if not named:
        in_order = list(before) == list(after)
        yield Difference(
            name, "the same files, packed in another way" if in_order else "files in another order"
        )


def _files_inside(name: str, before: Contents, after: Contents) -> Iterator[Difference]:
    for member in sorted({*before, *after}):
        first, second = before.get(member), after.get(member)
        if first == second:
            continue
        if first is None or second is None:
            what = f"only in the {'second' if first is None else 'first'}"
        else:
            parts = [key for key in first if first[key] != second[key]]
            what = f"another {', another '.join(parts)}"
        yield Difference(f"{name}/{member}", what)


def _images(name: str, one: Path, other: Path) -> Iterator[Difference]:
    """Both images are opened where nobody sees them, only to be read."""
    with _opened(one) as before, _opened(other) as after:
        named = list(_files_inside(name, before, after))
    yield from named or [Difference(name, "other bytes", IMAGE)]


@contextmanager
def _opened(image: Path) -> Iterator[Contents]:
    with tempfile.TemporaryDirectory(prefix="compare-") as folder:
        quiet = ["-quiet", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", folder]
        subprocess.run(["hdiutil", "attach", *quiet, str(image)], check=True)
        try:
            yield {
                path.relative_to(folder).as_posix(): {
                    "content": str(path.readlink()) if path.is_symlink() else sha256_of(path),
                    "right": path.lstat().st_mode,
                }
                for path in sorted(Path(folder).rglob("*"))
                if path.is_symlink() or path.is_file()
            }
        finally:
            subprocess.run(["hdiutil", "detach", "-quiet", folder], check=True)


def _sum_of_the_image(
    one: dict[str, Path], other: dict[str, Path], found: Difference
) -> Difference:
    """The sums and the cask name the sum of the image. When nothing else in them differs, they
    differ for the reason of the image."""
    if found.name.startswith(f"{PROVENANCE}/subject.") and ".dmg." in found.name:
        return replace(found, reason=SUM_OF_THE_IMAGE)
    # The other file for Homebrew, the formula, names the sum of the archive.
    casks = {name: "  sha256 " for name in one if name.endswith("-desktop.rb")}
    marks = {"SHA256SUMS": ".dmg"} | casks
    mark = marks.get(found.name)
    if mark is None or found.name not in other:
        return found
    texts = [set(files[found.name].read_text("utf-8").splitlines()) for files in (one, other)]
    is_only_that = all(mark in line for line in texts[0] ^ texts[1])
    return replace(found, reason=SUM_OF_THE_IMAGE) if is_only_that else found


def _contents(archive: Path) -> Contents:
    """What the archive says of each file, in its order. The bytes are read piece by piece."""
    found = {}
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            stream = tar.extractfile(member)
            digest = hashlib.sha256()
            while stream is not None and (piece := stream.read(1 << 20)):
                digest.update(piece)
            found[member.name] = {
                "content": digest.hexdigest(),
                "size": member.size,
                "right": member.mode,
                "time": member.mtime,
                "owner": (member.uid, member.gid, member.uname, member.gname),
                "kind": member.type,
            }
    return found


def _fields(name: str, one: Path, other: Path) -> Iterator[Difference]:
    before, after = (
        dict(_flat("", _by_name(json.loads(path.read_text("utf-8"))))) for path in (one, other)
    )
    changed = [key for key in sorted({*before, *after}) if before.get(key) != after.get(key)]
    for key in changed:
        what = f"{before.get(key, ABSENT)} and {after.get(key, ABSENT)}"
        yield Difference(f"{name}/{key}", what, REASONS.get(key))
    if not changed:
        yield Difference(name, "the same words, written in another way")


def _by_name(provenance: dict[str, Any]) -> dict[str, Any]:
    """With the digest of each file below its name, so that one file more moves no other one."""
    subjects = {item["name"]: item["digest"] for item in provenance["subject"]}
    return {**provenance, "subject": subjects}


def _flat(above: str, value: object) -> Iterator[tuple[str, object]]:
    if isinstance(value, dict | list):
        pairs = value.items() if isinstance(value, dict) else enumerate(value)
        for key, inner in pairs:
            yield from _flat(f"{above}.{key}" if above else str(key), inner)
    else:
        yield above, value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="compare.py")
    parser.add_argument("first", type=Path)
    parser.add_argument("second", type=Path)
    args = parser.parse_args(argv)
    try:
        found = compare(args.first, args.second)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for difference in found:
        print(difference)
    unknown = sum(1 for difference in found if difference.reason is None)
    print(f"{len(found)} differences, {unknown} without a reason")
    return 1 if unknown else 0


if __name__ == "__main__":
    raise SystemExit(main())
