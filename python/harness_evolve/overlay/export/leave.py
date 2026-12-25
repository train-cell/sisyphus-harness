"""A folder with changes of the overlay that a person can give to the public project.

Nothing is sent. The folder is made in the home of the harness, read back and looked at there, and
only when nothing private is in it does it come to the place that the person has named. There it is
read from the disk and looked at once more.

What is found is not taken out by itself: a file without one of its lines would be another change
than the one that was tried. The person changes it, or says in their own list why it may leave.
"""

from __future__ import annotations

import os
import re
import secrets
import shutil
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from email.utils import parseaddr
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import LINK
from scan_private import Policy

from harness_evolve.core.bundle import REPORT, bundles
from harness_evolve.observe.record import Json
from harness_evolve.overlay.commits import Own, history
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import FILE, listed, person
from harness_evolve.overlay.export.series import Leaves, Series, chosen, series
from harness_evolve.overlay.memo import held
from harness_evolve.overlay.names import BRANCH
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.project import ROOT
from harness_evolve.overlay.refusals import Refused

EXPORTS: Final = "exports"
GUIDE, REPORTS = "READ-ME.md", "reports"
RULES: Final = "policy/private-scan.toml"
_MAIL: Final = re.compile(r"[^\s<>@,;\"]+@[^\s<>@,;\"]+")
# With one of these, or with more bytes, `git am` writes the address in the place of the name.
_NO_NAME: Final = re.compile(r"[<>@\x00-\x1f\x7f]")
_LONGEST_NAME: Final = 60
_FROM: Final = re.compile(r"^From: (.*(?:\n[ \t].*)*)", re.MULTILINE)
_LARGEST_REPORT: Final = 1 << 20
_GUIDE: Final = """\
# {count} for the project

They begin at the commit `{base}` ({release}).

    git switch --create {branch} {base}
    git am --keep-cr {here}*.patch

{titles}
"""


@dataclass(frozen=True, slots=True)
class Leaving:
    """`names`: the ID of a change, or the beginning of a commit. Without one: everything."""

    names: tuple[str, ...]
    to: str
    # The folder in which the person stands.
    below: Path
    name: str
    mail: str


def export(overlay: Overlay, wish: Leaving) -> Json:
    name = " ".join(wish.name.split())
    _check_sign(name, wish.mail)
    place = _place_for(overlay, wish)
    with held(overlay.app_home, "export"):
        overlay.first()
        mine = overlay.app_home / "state" / EXPORTS
        # Of one that was killed.
        remove_tree(mine)
        base, tip = overlay.base(), overlay.tip()
        if base is None or tip is None:
            raise Refused("ERR_NOT_FOUND_OVERLAY")
        own = history(overlay.checkout, base, tip)
        said = listed(overlay.app_home)
        with series(overlay.checkout, name, wish.mail) as make:
            sign = make.sign()
            leaves, is_one = _leaves(make, base, tip, own, wish.names)
            overlay.tells("look")
            policy = _policy(make, base)
            words = person(
                overlay.system, overlay.app_home, overlay.checkout, base, own, policy, said.words
            )
            reader = Reader(policy, words, said.allow, lambda text: _redacted(overlay, text))
            release = overlay.release(base, own)
            files = _written(overlay, make, leaves, base, release)
            try:
                _write(mine, files)
                found = _looked_at(make, reader, mine, base, leaves, sign)
                _refuse(found, overlay.app_home)
                part = place.parent / f".{place.name}.{secrets.token_hex(4)}"
                shutil.copytree(mine, part)
                part.rename(place)
            finally:
                remove_tree(mine)
            overlay.tells("look again")
            reader.pictures.clear()
            try:
                again = _looked_at(make, reader, place, base, leaves, sign)
                _refuse(again, overlay.app_home)
            except BaseException:
                remove_tree(place)
                raise
        left_out = [one for one in chosen(own, wish.names) if not _is_in(one, leaves)]
        return {
            "folder": str(place),
            "files": sorted(files),
            "base": base,
            "release": release,
            "commits": [
                {
                    "title": one.title,
                    "own": [own.commit for own in one.own],
                    "changes": [own.change for own in one.own if own.change],
                    "paths": one.paths,
                }
                for one in leaves
            ],
            "is_one": is_one,
            "already_there": [one.title for one in left_out if len(one.parents) == 1],
            "sign": sign,
            "pictures": sorted(set(reader.pictures)),
            "allowed": [asdict(one) for one in sorted(found) if one.allowed is not None],
            "known": words.known,
            "commands": [
                f"git switch --create {_branch(leaves)} {base}",
                f"git am --keep-cr {_quoted(place)}/*.patch",
            ],
            "notes": overlay.notes.all,
        }


def _check_sign(name: str, mail: str) -> None:
    if not name or _NO_NAME.search(name) or len(name.encode()) > _LONGEST_NAME:
        raise Refused("ERR_INVALID_SIGN_NAME")
    if _MAIL.fullmatch(mail) is None:
        raise Refused("ERR_INVALID_SIGN_MAIL")


def _place_for(overlay: Overlay, wish: Leaving) -> Path:
    asked = wish.below / wish.to
    if os.path.lexists(asked):
        raise Refused("ERR_INVALID_PLACE_THERE", str(asked))
    if not asked.parent.is_dir():
        raise Refused("ERR_NOT_FOUND_PLACE", str(asked.parent))
    place = asked.parent.resolve() / asked.name
    for ours in (overlay.checkout, overlay.app_home.resolve()):
        if place.is_relative_to(ours):
            raise Refused("ERR_INVALID_PLACE_INSIDE", str(place), str(ours))
    return place


def _leaves(
    make: Series, base: str, tip: str, own: Sequence[Own], names: Sequence[str]
) -> tuple[list[Leaves], bool]:
    """The changes, and whether they could only be told as one."""
    wanted = chosen(own, names)
    if names:
        leaves, is_one = make.one_by_one(base, wanted), False
    else:
        try:
            leaves = make.one_by_one(base, [one for one in wanted if len(one.parents) == 1])
        except Refused:
            leaves = []
        # A person can have solved something by hand in a merge. Then only the whole is right.
        end = leaves[-1].commit if leaves else base
        is_one = make.git.tree_of(end) != make.git.tree_of(tip)
        if is_one:
            leaves = make.as_one(base, tip, wanted)
    if not leaves:
        raise Refused("ERR_NOT_FOUND_OWN")
    return leaves, is_one


def _is_in(one: Own, leaves: Sequence[Leaves]) -> bool:
    return any(one in leaving.own for leaving in leaves)


def _policy(make: Series, base: str) -> Policy:
    """The rules of the release to which the change goes."""
    try:
        text = make.git.ask("cat-file", "blob", f"{base}:{RULES}")
    except CoreError:
        return Policy.load(ROOT / RULES)
    held_in = make.folder / "rules.toml"
    held_in.write_bytes(text)
    return Policy.load(held_in)


def _redacted(overlay: Overlay, text: str) -> str:
    return str(overlay.system.call("trust.redact", {"text": text})["text"])


# ---------- the folder ----------


def _written(
    overlay: Overlay, make: Series, leaves: Sequence[Leaves], base: str, release: str
) -> dict[str, bytes]:
    files = {f"{at:04}.patch": make.patch(one) for at, one in enumerate(leaves, start=1)}
    for change in sorted({own.change for one in leaves for own in one.own if own.change}):
        report = bundles(overlay.app_home) / change / REPORT
        # What it was measured with stays here: the tasks of the person are in it.
        if report.is_file() and report.stat().st_size <= _LARGEST_REPORT:
            files[f"{REPORTS}/{change}.md"] = report.read_bytes()
    titles = "\n".join(f"{at}. {one.title}" for at, one in enumerate(leaves, start=1))
    count = "One change" if len(leaves) == 1 else f"{len(leaves)} changes"
    files[GUIDE] = _GUIDE.format(
        count=count, base=base, release=release, branch=_branch(leaves), here="", titles=titles
    ).encode()
    return files


def _write(folder: Path, files: dict[str, bytes]) -> None:
    folder.mkdir(mode=0o700, parents=True)
    for name, data in files.items():
        place = folder / name
        place.parent.mkdir(mode=0o700, exist_ok=True)
        place.write_bytes(data)


def _looked_at(
    make: Series, reader: Reader, folder: Path, base: str, leaves: Sequence[Leaves], sign: str
) -> list[Found]:
    """Everything that is on the disk, as somebody else would get it."""
    names = sorted(str(one.relative_to(folder)) for one in folder.rglob("*") if one.is_file())
    data = {name: (folder / name).read_bytes() for name in names}
    found: list[Found] = []
    patches = [name for name in names if name.endswith(".patch")]
    at = base
    trees = make.applied(base, [data[name] for name in patches])
    for name, one, tree in zip(patches, leaves, trees, strict=True):
        if tree != make.git.tree_of(one.commit):
            raise Refused("ERR_RECONCILE_EXPORT_READ", name)
        head = data[name].partition(b"\ndiff --git ")[0].decode("utf-8", "replace")
        found += reader.text(name, _unsigned(head, sign))
        for path, (before, mode, blob) in sorted(make.changed(at, tree).items()):
            if before is None:
                found += reader.name(path)
            if mode == LINK:
                found += reader.link(path, os.fsdecode(blob))
                continue
            was = None if before is None else dict(make.git.blobs([before]))[before]
            found += reader.file(path, blob, was)
        at = tree
    for name in names:
        if name not in patches:
            found += reader.name(name)
            found += reader.file(name, data[name])
    return list(dict.fromkeys(found))


def _unsigned(head: str, sign: str) -> str:
    """The beginning of a patch without the name that the person has given just now. Git writes some
    names in quotes, and a long one on more lines. The other lines keep their numbers."""
    top, blank, body = head.partition("\n\n")
    found = _FROM.search(top)
    if found is None:
        return head
    name, mail = parseaddr(re.sub(r"\n[ \t]", " ", found[1]))
    if f"{name} <{mail}>" != sign:
        return head
    lines = "\n" * found[0].count("\n")
    return top[: found.start()] + lines + top[found.end() :] + blank + body


def _refuse(found: Sequence[Found], app_home: Path) -> None:
    held_back = sorted(one for one in found if one.allowed is None)
    if not held_back:
        return
    lines = [f"{one.path}:{one.line}" if one.line else one.path for one in held_back]
    more: Json = {
        "found": [asdict(one) for one in held_back],
        "allowed": [asdict(one) for one in sorted(found) if one.allowed is not None],
        "list": str(app_home / "config" / FILE),
    }
    raise Refused("ERR_PRIVATE_FOUND", str(len(held_back)), *dict.fromkeys(lines), more=more)


def _branch(leaves: Sequence[Leaves]) -> str:
    changes = [own.change for one in leaves for own in one.own if own.change]
    if len(leaves) == 1 and len(changes) == 1:
        return changes[0]
    return f"from-{BRANCH}"


def _quoted(place: Path) -> str:
    """For a shell: everything but plain letters in quotes."""
    text = str(place)
    return text if re.fullmatch(r"[\w./-]+", text) else "'" + text.replace("'", "'\\''") + "'"
