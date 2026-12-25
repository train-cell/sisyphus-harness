"""Puts another commit in the place of the one on which the checkout stands.

Git would write the files one after the other, and a stop in the middle leaves a mixture that nobody
can name. Here a journal is written first, then every new file beside its place, then each one is
exchanged with the old one, then the index, and the branch is the last thing. So after a kill at any
point the next command knows what was meant, and finishes it or takes it back.

A file may only be what it was or what it becomes. Anything else has been written by somebody in the
meantime: it stays, it is named, and all the other files go back. A file that is the new one before
anything begins is nobody's to change: it is left out, and a way back does not touch it either.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from dataclasses import asdict, dataclass, field
from itertools import count
from pathlib import Path, PurePosixPath
from typing import Any, Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.journal import write_atomically
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import LINK, PROGRAM, REPOSITORY, Entry, Git

from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay.moves import exchange, move
from harness_evolve.overlay.names import IDENTITY
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import OTHER, branch_of, differences, quiet, stands

FORM: Final = 1
JOURNAL: Final = "overlay-switch.json"
# In the checkout, because only there a file can be exchanged in one step.
FOLDER: Final = ".harness-switch"
ASIDE, PART = "-aside", "-part"
# The index of the person as it was, with everything that they had chosen for their next commit.
INDEX: Final = "index"
# A second version of a file that somebody has written while it was exchanged.
SECOND: Final = "before-overlay"
FINISHED, TAKEN_BACK = "finished", "taken_back"
HEADS: Final = "refs/heads/"
# HFS does not see these letters in a name, so `.g<U+200C>it` would be the folder of git.
_UNSEEN: Final = re.compile("[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]")


@dataclass(frozen=True, slots=True)
class Ref:
    name: str
    # None: it is not there.
    old: str | None
    new: str | None


@dataclass(frozen=True, slots=True)
class Move:
    """`kind` is the command that asks for it, and `head` the branch on which the checkout stands
    afterwards."""

    kind: str
    old: str
    new: str
    refs: tuple[Ref, ...]
    head: str


@dataclass(frozen=True, slots=True)
class Ended:
    """What has become of a move that was stopped."""

    kind: str
    how: str
    # Files that somebody has written meanwhile. They are as that person has left them.
    kept: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class _File:
    path: str
    old: Entry | None
    new: Entry | None
    spare: Path


@dataclass(frozen=True, slots=True)
class _Told:
    """What the journal says."""

    move: Move
    files: list[_File]
    # What the index held when it began, as a digest.
    index: str
    # Paths that this disk takes for the name of another one here: `Readme` becomes `README`.
    twins: frozenset[str]
    # Folders on the way to one of the files. Some of them were a file, or become one.
    folders: frozenset[str]


class _Written(Exception):
    """Somebody else has written this file."""

    def __init__(self, path: str) -> None:
        super().__init__(path)
        self.path = path


# intentionally empty: not everybody wants to hear how far it is
def says_nothing(step: str) -> None:
    """For whoever is not told about the steps."""


@dataclass(slots=True)
class Switch:
    checkout: Path
    state: Path
    tells: Callable[[str], None] = says_nothing
    _git: Git = field(init=False)

    def __post_init__(self) -> None:
        self._git = quiet(self.checkout, **IDENTITY)

    @property
    def journal(self) -> Path:
        return self.state / JOURNAL

    @property
    def _folder(self) -> Path:
        return self.checkout / FOLDER

    def go(self, wanted: Move) -> None:
        old, new = self._git.entries(wanted.old), self._git.entries(wanted.new)
        paths = differences(old, new)
        refuse_unsafe(self.checkout, new, paths)
        if self.journal.exists() or os.path.lexists(self._folder):
            # A command that finds its own journal has ended it before it comes here.
            raise Refused("ERR_RECONCILE_SWITCH", FOLDER)
        told: dict[str, Any] = {
            "format": FORM,
            **asdict(wanted),
            "checkout": str(self.checkout),
            "index": self._index(),
            "files": [[path, _told(old.get(path)), _told(new.get(path))] for path in paths],
        }
        found = self._understood(told)
        here = {one.path: self._here(one, found) for one in found.files}
        others = [one.path for one in found.files if here[one.path] not in (one.old, one.new)]
        if others:
            raise Disturbed(tuple(sorted(others)))
        told["files"] = [one for one in told["files"] if here[one[0]] != new.get(one[0])]
        write_atomically(self.journal, json.dumps(told, indent=1) + "\n")
        _sync(self.state)
        self.tells("journal")
        self._through(self._understood(told))

    def recover(self) -> Ended | None:
        """Ends what a stop has left. None: there was nothing."""
        if not self.journal.exists():
            return None
        told = self._read()
        wanted = told.move
        now = [self._ref(ref.name) for ref in wanted.refs]
        if now == [ref.new for ref in wanted.refs]:
            self._end(wanted)
            return Ended(wanted.kind, FINISHED)
        self._unhang(told.files)
        if now == [ref.old for ref in wanted.refs]:
            try:
                self._through(told)
            except EvolveFailure as problem:
                if problem.code.startswith("ERR_RECONCILE"):
                    raise
                kept = problem.kept if isinstance(problem, Disturbed) else ()
                return Ended(wanted.kind, TAKEN_BACK, kept)
            return Ended(wanted.kind, FINISHED)
        # Somebody has moved the branch meanwhile, so nobody can say what the new state would be.
        return Ended(wanted.kind, TAKEN_BACK, self._back(told))

    def _read(self) -> _Told:
        try:
            told = json.loads(self.journal.read_text(encoding="utf-8"))
            if told["format"] == FORM and told["checkout"] == str(self.checkout):
                return self._understood(told)
        except (OSError, ValueError, KeyError, TypeError):
            pass  # intentionally ignored: it is said below, as for one of another checkout
        raise Refused("ERR_RECONCILE_JOURNAL", str(self.journal), FOLDER)

    def _understood(self, told: Mapping[str, Any]) -> _Told:
        """What goes away comes first, the deepest first, because a file can become a folder."""
        found = [
            _File(path, _entry(old), _entry(new), self._folder / str(number))
            for number, (path, old, new) in enumerate(told["files"])
        ]
        gone = sorted((one for one in found if one.new is None), key=_path, reverse=True)
        there = sorted((one for one in found if one.new is not None), key=_path)
        names = Counter(_plain_path(one.path) for one in found)
        return _Told(
            Move(
                told["kind"],
                told["old"],
                told["new"],
                tuple(Ref(**one) for one in told["refs"]),
                told["head"],
            ),
            [*gone, *there],
            told["index"],
            frozenset(one.path for one in found if names[_plain_path(one.path)] > 1),
            frozenset(str(way) for one in found for way in PurePosixPath(one.path).parents),
        )

    # ---------- there ----------

    def _through(self, told: _Told) -> None:
        try:
            self._lay_out(told)
            self.tells("laid out")
            for one in told.files:
                self._forward(one, told)
                self.tells(f"file {one.path}")
            self._choose(told)
            self.tells("index")
            for one in told.files:
                # Somebody can have saved a file after it had been exchanged.
                if self._here(one, told) != one.new:
                    raise _Written(one.path)
            for folder in {(self.checkout / one.path).parent for one in told.files}:
                _sync(folder)
            self._move_refs(told.move)
        except (_Written, CoreError, OSError, EvolveFailure) as problem:
            raise self._gave_up(told, problem) from None
        self.tells("branch")
        self._end(told.move)

    def _gave_up(self, told: _Told, problem: Exception) -> EvolveFailure:
        kept = self._back(told)
        if isinstance(problem, _Written):
            return Disturbed(tuple(sorted({problem.path, *kept})))
        if kept:
            return Disturbed(kept)
        if isinstance(problem, EvolveFailure):
            return problem
        if isinstance(problem, CoreError):
            return Refused("ERR_GIT", problem.message)
        assert isinstance(problem, OSError)
        return Refused("ERR_OVERLAY_FILE", str(problem.filename or FOLDER), problem.strerror or "")

    def _lay_out(self, told: _Told) -> None:
        """Every new file, with its bytes on the disk, before the first old one is touched. So a
        full disk stops it while nothing has changed yet."""
        self._folder.mkdir(mode=0o700, exist_ok=True)
        (self._folder / ".gitignore").write_text("*\n", encoding="utf-8")
        kept, index = self._folder / INDEX, self._index_file()
        if not kept.exists() and index.exists() and self._index() == told.index:
            part = kept.with_name(INDEX + PART)
            part.unlink(missing_ok=True)
            _synced(part, index.read_bytes(), 0o600)
            part.rename(kept)
        missing = [
            one
            for one in told.files
            if one.new and not self._is_exchanged(one, told) and not _is_laid(one)
        ]
        # Git gives the bytes in the order in which it was asked.
        given = self._git.blobs(one.new.blob for one in missing if one.new)
        for one, (_, data) in zip(missing, given, strict=True):
            assert one.new is not None
            self._lay(one, one.new, data)
        _sync(self._folder)

    def _is_exchanged(self, one: _File, told: _Told) -> bool:
        """The other name has then what stood there, and that is not written over."""
        return one.new is not None and self._here(one, told) == one.new

    def _forward(self, one: _File, told: _Told) -> None:
        place = self.checkout / one.path
        here = self._here(one, told)
        if here == one.new:
            # An earlier try has come so far. It was stopped before it looked at what it had taken.
            if self._is_strange(one):
                self._give_back(one)
                raise _Written(one.path)
            return
        if here != one.old:
            raise _Written(one.path)
        if one.new is None:
            move(place, one.spare)
            if self._is_strange(one):
                self._give_back(one)
                raise _Written(one.path)
            self._remove_empty(place.parent)
            return
        if one.old is None:
            try:
                place.parent.mkdir(parents=True, exist_ok=True)
                move(one.spare, place)
            except (FileExistsError, NotADirectoryError):
                raise _Written(one.path) from None
            return
        exchange(place, one.spare)
        if self._is_strange(one):
            self._give_back(one)
            raise _Written(one.path)

    def _is_strange(self, one: _File) -> bool:
        """Under the other name is something that we have not written, and git has it nowhere."""
        return _of(one.spare, _any(one)) not in (None, one.old, one.new)

    def _give_back(self, one: _File) -> None:
        """What somebody has written gets its place again. When they save once more in the same
        moment, the newest one gets it."""
        if one.new is None:
            self._hang_back(one)
            return
        place, given = self.checkout / one.path, _of(one.spare, _any(one))
        exchange(place, one.spare)
        while self._is_strange(one) and (newer := _of(one.spare, _any(one))) != given:
            exchange(place, one.spare)
            if _of(one.spare, _any(one)) == given:
                return
            given = newer

    def _hang_back(self, one: _File) -> bool:
        """False: something else is there now, and this one stands beside it."""
        try:
            move(one.spare, self.checkout / one.path)
        except FileExistsError:
            self._beside(one)
            return False
        return True

    def _beside(self, one: _File) -> None:
        """Somebody has written two versions of it, and none of them is lost."""
        for number in count(1):
            more = "" if number == 1 else f"-{number}"
            place = self.checkout / f"{one.path}.{SECOND}{more}"
            place.parent.mkdir(parents=True, exist_ok=True)
            try:
                move(one.spare, place)
            except FileExistsError:
                # intentionally ignored: that name is taken, and the next number is tried
                continue
            return

    def _lay(self, one: _File, entry: Entry, data: bytes) -> None:
        """Whole or not at all, so what stands under this name is never the half of a file."""
        if self._is_strange(one):
            self._beside(one)
        one.spare.unlink(missing_ok=True)
        part = one.spare.with_name(one.spare.name + PART)
        part.unlink(missing_ok=True)
        _write(part, entry, data)
        part.rename(one.spare)

    # ---------- the index and the branch ----------

    def _index(self) -> str:
        return hashlib.sha256(self._git.ask("ls-files", "--stage", "-z")).hexdigest()

    def _index_file(self) -> Path:
        words = ("rev-parse", "--path-format=absolute", "--git-path", "index")
        return Path(self._git.line(*words))

    def _choose(self, told: _Told) -> None:
        now = self._index()
        if now == _index_of(self._git.entries(told.move.new)):
            return
        if now != told.index:
            raise Refused("ERR_HUMAN_DRIFT_INDEX")
        self._git.ask("read-tree", told.move.new)

    def _choose_back(self, told: _Told) -> None:
        """The index of the person comes back byte for byte, in the way of git: under the name of
        its lock first."""
        kept, index = self._folder / INDEX, self._index_file()
        if self._index() != _index_of(self._git.entries(told.move.new)) or not kept.exists():
            return
        lock = index.with_name(f"{index.name}.lock")
        try:
            if not (lock.exists() and lock.samefile(kept)):
                os.link(kept, lock)
            lock.rename(index)
        except OSError as problem:
            raise Refused("ERR_RECONCILE_INDEX", problem.strerror or "") from None

    def _move_refs(self, wanted: Move) -> None:
        nothing = "0" * len(wanted.old)
        lines = ["start"]
        for ref in wanted.refs:
            if ref.new is None:
                lines.append(f"delete {ref.name} {ref.old}")
            else:
                lines.append(f"update {ref.name} {ref.new} {ref.old or nothing}")
        lines += ["prepare", "commit", ""]
        self._git.ask("update-ref", "-m", f"overlay {wanted.kind}", "--stdin", given=_raw(lines))

    def _end(self, wanted: Move) -> None:
        """The branch says the new state, so there is nothing left that could go wrong."""
        head = HEADS + wanted.head
        if branch_of(self._git) != wanted.head:
            self._git.ask("symbolic-ref", "-m", f"overlay {wanted.kind}", "HEAD", head)
            self.tells("head")
        self._clean()

    def _clean(self) -> None:
        remove_tree(self._folder)
        self.tells("cleaned")
        self.journal.unlink()

    # ---------- and back ----------

    def _back(self, told: _Told) -> tuple[str, ...]:
        """Every file that is the new one becomes the old one again. The others are not ours."""
        kept = []
        for one in reversed(told.files):
            try:
                if not self._undone(one, told):
                    kept.append(one.path)
            except OSError as problem:
                raise Refused("ERR_RECONCILE_FILE", one.path, problem.strerror or "") from None
            self.tells(f"back {one.path}")
        self._choose_back(told)
        self._clean()
        return tuple(sorted(kept))

    def _undone(self, one: _File, told: _Told) -> bool:
        place, here = self.checkout / one.path, self._here(one, told)
        if here == one.old:
            return True
        if here != one.new:
            return False
        if one.old is None:
            if self._is_strange(one):
                self._beside(one)
            one.spare.unlink(missing_ok=True)
            move(place, one.spare)
            if self._is_strange(one):
                self._hang_back(one)
                return False
            self._remove_empty(place.parent)
            return True
        self._old_again(one)
        if one.new is None:
            place.parent.mkdir(parents=True, exist_ok=True)
            return self._hang_back(one)
        exchange(place, one.spare)
        if self._is_strange(one):
            self._give_back(one)
            return False
        return True

    def _old_again(self, one: _File) -> None:
        """The old file is beside its place. Where it is not, git has it."""
        assert one.old is not None
        if _of(one.spare, one.old) == one.old:
            return
        [(_, data)] = self._git.blobs([one.old.blob])
        self._lay(one, one.old, data)

    def _unhang(self, files: list[_File]) -> None:
        """A stop inside an exchange, on a disk that needs three steps for it."""
        for one in files:
            aside = one.spare.with_name(one.spare.name + ASIDE)
            if not os.path.lexists(aside):
                continue
            if os.path.lexists(one.spare):
                move(aside, self.checkout / one.path)
            else:
                aside.rename(one.spare)

    # ---------- small things ----------

    def _here(self, one: _File, told: _Told) -> Entry | None:
        found = stands(self.checkout, one.path, _any(one))
        if found is not None and one.path in told.twins and not _is_named(self.checkout, one.path):
            return None  # The disk has shown the other one.
        if found == OTHER and one.path in told.folders and _is_folder(self.checkout / one.path):
            return None  # The files in it have a line of their own.
        return found

    def _ref(self, name: str) -> str | None:
        found = self._git.line("for-each-ref", "--format=%(objectname)", name)
        return found or None

    def _remove_empty(self, folder: Path) -> None:
        """Git knows no empty folder, so one that holds nothing any more goes too."""
        while folder != self.checkout:
            try:
                folder.rmdir()
            except OSError:
                return  # Something is in it that is not ours.
            folder = folder.parent


class Disturbed(Refused):
    """Somebody has written files while they were changed. Theirs stay, and nothing else has."""

    def __init__(self, kept: tuple[str, ...]) -> None:
        super().__init__("ERR_HUMAN_DRIFT", *kept)
        self.kept = kept


def refuse_unsafe(checkout: Path, new: Mapping[str, Entry], paths: list[str]) -> None:
    """What may not come into the files of a person. `paths`: what of the new state is new here."""
    for path in paths:
        entry = new.get(path)
        if entry is not None and entry.mode == REPOSITORY:
            raise Refused("ERR_INVALID_RELEASE_FILE", f"{path} (a repository of its own)")
        if entry is not None and not is_safe(path):
            raise Refused("ERR_INVALID_RELEASE_FILE", repr(path))
    # Here `a` and `A` are one file. The second one would be written over the first, or through it
    # to somewhere else when the first is a link.
    if (checkout / ".GIT").exists() and (doubled := _same_on_disk(new)):
        raise Refused("ERR_INVALID_RELEASE_FILE", *doubled)


def _same_on_disk(paths: Iterable[str]) -> list[str]:
    """Paths with another spelling of the same file or folder beside them."""
    spelled: dict[str, str] = {}
    found: list[str] = []
    for path in sorted(paths):
        ways = [path, *(str(way) for way in PurePosixPath(path).parents)]
        others = [spelled.setdefault(_plain_path(way), way) for way in ways]
        if others != ways:
            found.append(path)
    return found


def is_safe(path: str) -> bool:
    """Git refuses these names too when it writes files, and here it does not write them."""
    names = [_plain(name) for name in path.replace("\\", "/").split("/")]
    ours = (".git", "git~1", "", ".", "..")
    return names[0] != FOLDER and not any(name in ours for name in names)


def _plain(name: str) -> str:
    return unicodedata.normalize("NFC", _UNSEEN.sub("", name)).casefold().rstrip(" .") or name


def _plain_path(path: str) -> str:
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", path).casefold())


def _is_named(root: Path, path: str) -> bool:
    """The folders have exactly these names. A disk that does not tell `a` from `A` finds a file
    also under a name that it does not have."""
    folder = root
    for name in path.split("/"):
        if all(one.name != name for one in folder.iterdir()):
            return False
        folder /= name
    return True


def _is_folder(place: Path) -> bool:
    return place.is_dir() and not place.is_symlink()


def _index_of(tree: Mapping[str, Entry]) -> str:
    """The digest of an index that holds exactly this tree, in the order of git."""
    lines = sorted((os.fsencode(path), entry) for path, entry in tree.items())
    text = b"".join(
        b"%s %s 0\t%s\0" % (entry.mode.encode(), entry.blob.encode(), path) for path, entry in lines
    )
    return hashlib.sha256(text).hexdigest()


def _told(entry: Entry | None) -> list[str] | None:
    return None if entry is None else [entry.mode, entry.blob]


def _entry(told: list[str] | None) -> Entry | None:
    return None if told is None else Entry(*told)


def _any(one: _File) -> Entry:
    found = one.old or one.new
    assert found is not None
    return found


def _path(one: _File) -> str:
    return one.path


def _of(place: Path, like: Entry) -> Entry | None:
    return stands(place.parent, place.name, like)


def _is_laid(one: _File) -> bool:
    return one.new is not None and _of(one.spare, one.new) == one.new


def _write(place: Path, entry: Entry, data: bytes) -> None:
    if entry.mode == LINK:
        place.symlink_to(os.fsdecode(data))
        return
    # The system takes away what the person does not give to others, as it does for git.
    mode = 0o777 if entry.mode == PROGRAM else 0o666
    _synced(place, data, mode)


def _synced(place: Path, data: bytes, mode: int) -> None:
    with os.fdopen(os.open(place, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())


def _sync(folder: Path) -> None:
    """The names in it are on the disk too. A folder that is gone has none."""
    try:
        opened = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    except (FileNotFoundError, NotADirectoryError):
        return
    try:
        os.fsync(opened)
    finally:
        os.close(opened)


def _raw(lines: list[str]) -> bytes:
    return "\n".join(lines).encode()
