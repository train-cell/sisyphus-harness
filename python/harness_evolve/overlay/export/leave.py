"""A folder with changes of the overlay that a person can give to the public project.

Nothing is sent. The folder is made in the home of the harness, read back and looked at there, and
only when nothing private is in it is it written beside the place that the person has named, below a
hidden name. It gets its own name when the disk has the very bytes that have passed. There it is
read and looked at once more, and when that fails it goes again: this one folder, known by its
number on the disk, and never another one that has its name by now.

What is found is not taken out by itself: a file without one of its lines would be another change
than the one that was tried. The person changes it, or says in their own list why it may leave.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import secrets
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from email.utils import parseaddr
from functools import partial
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import LINK, REPOSITORY, Git
from scan_private import Policy

from harness_evolve.core.bundle import REPORT, bundles
from harness_evolve.observe.record import Json
from harness_evolve.overlay.commits import Own, history
from harness_evolve.overlay.export.look import Found, Reader
from harness_evolve.overlay.export.person import FILE, at_home, listed, person
from harness_evolve.overlay.export.series import Leaves, Series, chosen, series
from harness_evolve.overlay.memo import held
from harness_evolve.overlay.moves import move
from harness_evolve.overlay.names import BRANCH
from harness_evolve.overlay.overlay import Overlay
from harness_evolve.overlay.project import ROOT
from harness_evolve.overlay.refusals import Refused

EXPORTS: Final = "exports"
_BESIDE: Final = "beside.json"
# With these words everybody gets the same files, whatever their own git is told to do with spaces
# at the end of a line, with a line of scissors, and with brackets in a title.
_APPLY: Final = "git am --keep-cr"
_AS_IT_IS: Final = "--whitespace=nowarn --no-scissors --keep-non-patch"
GUIDE, REPORTS = "READ-ME.md", "reports"
_RULES: Final = "policy/private-scan.toml"
_MAIL: Final = re.compile(r"[^\s<>@,;\"]+@[^\s<>@,;\"]+")
# With one of these, or with more bytes, `git am` writes the address in the place of the name.
_NO_NAME: Final = re.compile(r"[<>@\x00-\x1f\x7f]")
_LONGEST_NAME: Final = 60
_FROM: Final = re.compile(r"^From: (.*(?:\n[ \t].*)*)", re.MULTILINE)
_LARGEST_REPORT: Final = 1 << 20
# Enough letters of a commit to know it, and of a name for a hidden folder beside it.
_SHORT, _LONGEST_PART = 10, 40
_GUIDE: Final = """\
# {count} for the project

They begin at the commit `{base}` ({release}).

    git switch --create {branch} {base}
    {apply} *.patch {as_it_is}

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
        base, tip = overlay.base(), overlay.tip()
        if base is None or tip is None:
            raise Refused("ERR_NOT_FOUND_OVERLAY")
        own = history(overlay.checkout, base, tip)
        with (
            _workshop(overlay.app_home) as mine,
            series(overlay.checkout, name, wish.mail, mine) as make,
        ):
            sign = make.sign()
            is_public = overlay.is_public(base, own)
            if not is_public:
                overlay.notes.add("no_release", base[:12])
            policy = policy_of(make.git, base, make.folder)
            reader = reader_for(overlay, policy, base, own, is_public=is_public)
            try:
                leaves, is_one = _named(own, reader, lambda: _leaves(make, base, tip, own, wish))
                overlay.tells("look")
                release = overlay.release(base, own)
                files = _written(overlay, make, leaves, base, release)
                looks = partial(
                    _looked_at, make, reader, base=base, leaves=leaves, is_public=is_public
                )
                allowed = _put(overlay, reader, files, (mine, place), looks)
            except CoreError as problem:
                # Git names the files that it is about.
                raise CoreError(problem.code, reader.told(problem.message)) from None
        left_out = [one for one in chosen(own, wish.names) if not _is_in(one, leaves)]
        said = at_home(place)
        return {
            "folder": said,
            "files": sorted(files),
            "base": base,
            "release": release,
            "commits": [
                {
                    "title": reader.said(one.title),
                    "own": [own.commit for own in one.own],
                    "changes": [own.change for own in one.own if own.change],
                    "paths": [reader.shown(path) for path in one.paths],
                }
                for one in leaves
            ],
            "is_one": is_one,
            "already_there": [reader.said(one.title) for one in left_out if len(one.parents) == 1],
            "sign": sign,
            "pictures": sorted(set(reader.pictures)),
            "allowed": [asdict(one) for one in allowed],
            "known": reader.person.known,
            "commands": [
                f"git switch --create {_branch(leaves)} {base}",
                f"{_APPLY} {_quoted(said)}/*.patch {_AS_IT_IS}",
            ],
            "notes": overlay.notes.all,
        }


def reader_for(
    overlay: Overlay, policy: Policy, base: str, own: Sequence[Own], *, is_public: bool
) -> Reader:
    home, said = overlay.app_home, listed(overlay.app_home)
    about = (overlay.checkout, base, own, policy, said.words)
    words = person(overlay.system, home, *about, is_public=is_public)
    if words.read is not None:
        overlay.notes.add("older_projects", str(words.read), at_home(home / "config" / FILE))
    return Reader(policy, words, said.allow, lambda text: _redacted(overlay, text))


def _named[T](own: Sequence[Own], reader: Reader, act: Callable[[], T]) -> T:
    """A refusal is about a change or about files, and each of them can be called like the person.
    Then the change is named by its commit."""
    try:
        return act()
    except Refused as problem:
        commits = {one.title: one.commit[:_SHORT] for one in own}
        about = [
            commits[one] if one in commits and reader.is_private(one) else reader.shown(one)
            for one in problem.about
        ]
        raise Refused(problem.code, *about, more=problem.more) from None


def _put(
    overlay: Overlay,
    reader: Reader,
    files: dict[str, bytes],
    places: tuple[Path, Path],
    looks: Callable[[Path], list[Found]],
) -> list[Found]:
    """Into the place, when nothing is found. What the person lets out comes back."""
    mine, place = places
    first = mine / "folder"
    first.mkdir(mode=0o700)
    _write(first, files)
    found = looks(first)
    refuse(found, overlay)
    try:
        part, key = _beside(place, mine)
        overlay.tells("write")
        _write(part, files)
        if _read(part) != files:
            raise Refused("ERR_RECONCILE_EXPORT_READ", at_home(place))
        move(part, place)
        is_done = False
        try:
            overlay.tells("look again")
            reader.pictures.clear()
            refuse(looks(place), overlay)
            is_done = True
        finally:
            if not is_done:
                _remove(place, key)
    except FileExistsError:
        raise Refused("ERR_INVALID_PLACE_THERE", at_home(place)) from None
    except OSError as problem:
        why = problem.strerror or type(problem).__name__
        raise Refused("ERR_OVERLAY_FILE", at_home(place), why) from None
    return sorted(one for one in found if one.allowed is not None)


# ---------- places ----------


@contextmanager
def _workshop(app_home: Path) -> Iterator[Path]:
    """Everything that an export writes before it is done lies here or is written down here, so the
    next one clears away what a killed one has left."""
    mine = app_home / "state" / EXPORTS
    _clear(mine)
    mine.mkdir(mode=0o700, parents=True)
    try:
        yield mine
    finally:
        _clear(mine)


def _clear(mine: Path) -> None:
    # intentionally ignored: without this note nothing was written beside the place
    with contextlib.suppress(OSError, ValueError, KeyError):
        told = json.loads((mine / _BESIDE).read_text(encoding="utf-8"))
        _remove(Path(told["path"]), tuple(told["key"]))
    remove_tree(mine)


def _remove(folder: Path, key: tuple[int, ...]) -> None:
    """By its number on the disk: somebody can have moved it away and put another one there."""
    # intentionally ignored: it is not there any more
    with contextlib.suppress(FileNotFoundError):
        if _key(folder) == key:
            remove_tree(folder)


def _beside(place: Path, mine: Path) -> tuple[Path, tuple[int, int]]:
    """On the disk of the place, so that the last step only changes a name."""
    part = place.with_name(f".{place.name[:_LONGEST_PART]}.{secrets.token_hex(4)}")
    part.mkdir(mode=0o700)
    key = _key(part)
    (mine / _BESIDE).write_text(json.dumps({"path": str(part), "key": key}), encoding="utf-8")
    return part, key


def _key(folder: Path) -> tuple[int, int]:
    found = folder.lstat()
    return found.st_dev, found.st_ino


def _check_sign(name: str, mail: str) -> None:
    if not name or _NO_NAME.search(name) or len(name.encode()) > _LONGEST_NAME:
        raise Refused("ERR_INVALID_SIGN_NAME")
    if _MAIL.fullmatch(mail) is None:
        raise Refused("ERR_INVALID_SIGN_MAIL")


def _place_for(overlay: Overlay, wish: Leaving) -> Path:
    asked = wish.below / wish.to
    if os.path.lexists(asked):
        raise Refused("ERR_INVALID_PLACE_THERE", at_home(asked))
    if not asked.parent.is_dir():
        raise Refused("ERR_NOT_FOUND_PLACE", at_home(asked.parent))
    place = asked.parent.resolve() / asked.name
    for ours in (overlay.checkout, overlay.app_home.resolve()):
        if place.is_relative_to(ours):
            raise Refused("ERR_INVALID_PLACE_INSIDE", at_home(place), at_home(ours))
    return place


def _leaves(
    make: Series, base: str, tip: str, own: Sequence[Own], wish: Leaving
) -> tuple[list[Leaves], bool]:
    """The changes, and whether they could only be told as one."""
    wanted = chosen(own, wish.names)
    if wish.names:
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


def policy_of(git: Git, base: str, folder: Path) -> Policy:
    """The rules of the release, and not the ones that the person has in their own checkout."""
    try:
        text = git.ask("cat-file", "blob", f"{base}:{_RULES}")
    except CoreError:
        return Policy.load(ROOT / _RULES)
    held_in = folder / "rules.toml"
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
        count=count,
        base=base,
        release=release,
        branch=_branch(leaves),
        apply=_APPLY,
        as_it_is=_AS_IT_IS,
        titles=titles,
    ).encode()
    return files


def _write(folder: Path, files: dict[str, bytes]) -> None:
    for name, data in files.items():
        place = folder / name
        place.parent.mkdir(mode=0o700, exist_ok=True)
        place.write_bytes(data)


def _read(folder: Path) -> dict[str, bytes]:
    names = (str(one.relative_to(folder)) for one in folder.rglob("*") if one.is_file())
    return {name: (folder / name).read_bytes() for name in names}


def _looked_at(
    make: Series,
    reader: Reader,
    folder: Path,
    base: str,
    leaves: Sequence[Leaves],
    *,
    is_public: bool = True,
) -> list[Found]:
    """Everything that is on the disk, as somebody else would get it. `is_public`: they have the
    base already."""
    sign = make.sign()
    data = _read(folder)
    names = sorted(data)
    found: list[Found] = []
    patches = [name for name in names if name.endswith(".patch")]
    if len(patches) != len(leaves):
        raise Refused("ERR_RECONCILE_EXPORT_READ", f"{len(patches)} / {len(leaves)} patches")
    at = base
    trees = make.applied(base, [data[name] for name in patches])
    for name, one, tree in zip(patches, leaves, trees, strict=True):
        if tree != make.git.tree_of(one.commit):
            raise Refused("ERR_RECONCILE_EXPORT_READ", name)
        head = data[name].partition(b"\ndiff --git ")[0].decode("utf-8", "replace")
        begins = len(found)
        # The newest of them, when they are told as one.
        found += reader.message(name, one.own[-1].commit[:_SHORT], _unsigned(head, sign))
        for path, (before, mode, blob) in sorted(make.changed(at, tree).items()):
            if before is None:
                found += reader.name(path)
            if mode == REPOSITORY:
                found += reader.repository(path)
                continue
            if mode == LINK:
                found += reader.link(path, os.fsdecode(blob))
                continue
            was = None if before is None else dict(make.git.blobs([before]))[before]
            found += reader.file(path, blob, was)
        if len(one.own) == 1:
            mine = one.own[0].commit[:_SHORT]
            found[begins:] = [replace(each, commit=mine) for each in found[begins:]]
        if not is_public:
            for path, old in sorted(make.taken(base, at, tree, data[name]).items()):
                found += reader.before(path, old)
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


def _anew(found: Sequence[Found]) -> Json | None:
    """How a commit is made anew out of which something has to go. A later one can have taken it
    out already, and then it leaves with the earlier one all the same. The oldest is the first."""
    commits = list(dict.fromkeys(one.commit for one in found if one.commit))
    if not commits:
        return None
    # The merge of an update comes again, and a commit that has nothing left goes.
    begin = f"git rebase --interactive --rebase-merges --empty=drop {commits[0]}^"
    return {
        "commits": commits,
        "commands": [begin, "git commit --all --amend", "git rebase --continue"],
    }


def refuse(found: Sequence[Found], overlay: Overlay) -> None:
    open_ones = [one for one in found if one.allowed is None]
    held_back = sorted(open_ones)
    if not held_back:
        return
    lines = [f"{one.path}:{one.line}" if one.line else one.path for one in held_back]
    more: Json = {
        "found": [asdict(one) for one in held_back],
        "allowed": [asdict(one) for one in sorted(found) if one.allowed is not None],
        "list": at_home(overlay.app_home / "config" / FILE),
        "anew": _anew(open_ones),
        "notes": overlay.notes.all,
    }
    raise Refused("ERR_PRIVATE_FOUND", str(len(held_back)), *dict.fromkeys(lines), more=more)


def _branch(leaves: Sequence[Leaves]) -> str:
    changes = [own.change for one in leaves for own in one.own if own.change]
    if len(leaves) == 1 and len(changes) == 1:
        return changes[0]
    return f"from-{BRANCH}"


def _quoted(place: str) -> str:
    """For a shell: everything but plain letters in quotes, and `~` outside of them."""
    home = "~/" if place.startswith("~/") else ""
    rest = place.removeprefix(home)
    if re.fullmatch(r"[\w./-]+", rest):
        return place
    return home + "'" + rest.replace("'", "'\\''") + "'"
