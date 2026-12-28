"""Puts another commit in the place of the one on which the checkout stands.

Git would write the files one after the other, and a stop in the middle leaves a mixture that nobody
can name. Here a journal is written first, then every new file beside its place, then each one is
exchanged with the old one, then the index, and the branch is the last thing. So after a kill at any
point the next command knows what was meant, and finishes it or takes it back.

A file may only be what it was or what it becomes. Anything else has been written by somebody in the
meantime: it stays, it is named, and all the other files go back. A file that is the new one before
anything begins is nobody's to change, and a way back does not touch it either. When the person goes
to another branch with their own git after a kill, the files are those of that branch, and the next
command takes back only what git still holds as the old one there.

A stop (Ctrl-C, SIGTERM) waits until this is through, because the next command would have to start
out of the very files that are half exchanged. SIGKILL waits for nobody: the guide says what helps.
"""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import os
import signal
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from itertools import count
from pathlib import Path, PurePosixPath
from typing import Final, NoReturn

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import LINK, Entry, Git

from harness_evolve.errors import EvolveFailure
from harness_evolve.overlay.journal import (
    JOURNAL,
    File,
    Move,
    Told,
    plan,
    read,
    understood,
    write_down,
)
from harness_evolve.overlay.moves import exchange, move, sync, write, write_synced
from harness_evolve.overlay.names import IDENTITY, TIP
from harness_evolve.overlay.paths import (
    FOLDER,
    is_folder,
    is_named,
    left_in,
    plain_path,
    refuse_unsafe,
    spell,
)
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import OTHER, branch_of, differences, quiet, stands

ASIDE, PART = "-aside", "-part"
# The index of the person as it was, with everything that they had chosen for their next commit.
INDEX: Final = "index"
# A second version of a file that somebody has written while it was exchanged.
SECOND: Final = "before-overlay"
FINISHED, TAKEN_BACK = "finished", "taken_back"
HEADS: Final = "refs/heads/"
_STOPS: Final = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


@dataclass(frozen=True, slots=True)
class Ended:
    """What has become of a move that was stopped."""

    kind: str
    how: str
    # Files that somebody has written meanwhile. They are as that person has left them.
    kept: tuple[str, ...] = ()


class _Written(Exception):
    """Somebody else has written this file."""

    def __init__(self, path: str) -> None:
        super().__init__(path)
        self.path = path


@contextmanager
def _undisturbed() -> Iterator[None]:
    """A stop comes when this is over. It takes seconds. The mask is for this thread and for every
    git that it starts, because a terminal tells those too. The client of the kernel has a thread
    of its own, and what comes to that one is only written down until then."""
    came: list[int] = []
    before = signal.pthread_sigmask(signal.SIG_BLOCK, _STOPS)
    handlers = {number: signal.getsignal(number) for number in _STOPS}
    try:
        for number in _STOPS:
            signal.signal(number, lambda given, _: came.append(given))
        yield
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
        signal.pthread_sigmask(signal.SIG_SETMASK, before)
        if came:
            signal.raise_signal(came[0])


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

    def _tells(self, step: str) -> None:
        # intentionally ignored: the window is closed, so nobody reads it. The files may not stay
        # half exchanged because of that.
        with contextlib.suppress(OSError):
            self.tells(step)

    def go(self, wanted: Move) -> None:
        old, new = self._git.entries(wanted.old), self._git.entries(wanted.new)
        refuse_unsafe(self.checkout, new, differences(old, new))
        with self._alone(), _undisturbed():
            if self.journal.exists() or os.path.lexists(self._folder):
                # A command that finds its own journal has ended it before it comes here.
                raise Refused("ERR_RECONCILE_SWITCH", FOLDER)
            told = plan(wanted, self.checkout, self._index(), old, new)
            found = understood(told, self.checkout)
            there = set(self._in_the_way(found))
            here = {one.path: self._here(one, found) for one in found.files}
            others = {one.path for one in found.files if here[one.path] not in (one.old, one.new)}
            if others - there:
                raise Disturbed(tuple(sorted(others | there)))
            if there:
                raise Refused("ERR_HUMAN_DRIFT_WAY", *sorted(there))
            told["there"] = [path for path in here if here[path] == new.get(path)]
            write_down(self.journal, told)
            self._tells("journal")
            self._through(understood(told, self.checkout))

    def in_the_way(self, old: str, new: str) -> tuple[str, ...]:
        """What stands on the disk where the new state brings a file, while git does not hold it. An
        update asks before its checks: they take hours, and to say it after them is too late."""
        asked = Move("", old, new, (), "")
        told = plan(asked, self.checkout, "", self._git.entries(old), self._git.entries(new))
        return self._in_the_way(understood(told, self.checkout))

    def _in_the_way(self, told: Told) -> tuple[str, ...]:
        gone = {plain_path(one.path) for one in told.files if one.new is None}
        found = (self._blocks(one, told, gone) for one in told.files if one.old is None)
        return tuple(sorted({one for one in found if one is not None}))

    def _blocks(self, one: File, told: Told, gone: set[str]) -> str | None:
        for way in [*map(str, reversed(PurePosixPath(one.path).parents))][1:]:
            place = self.checkout / way
            if os.path.lexists(place) and not is_folder(place) and plain_path(way) not in gone:
                return way
        here = self._here(one, told)
        if here is None and is_folder(self.checkout / one.path):
            is_elsewhere = self._is_behind_a_link(one, told)
            return None if is_elsewhere else left_in(self.checkout, one.path, gone)
        return None if here in (None, one.new) else one.path

    @contextmanager
    def _alone(self) -> Iterator[None]:
        """Each home of the harness has a lock of its own, and two of them can have one checkout."""
        opened = os.open(self.checkout, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            try:
                fcntl.flock(opened, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refused("ERR_BUSY_HOME") from None
            yield
        finally:
            os.close(opened)

    def recover(self) -> Ended | None:
        """Ends what a stop has left. None: there was nothing."""
        if not self.journal.exists():
            if os.path.lexists(self._folder):
                self._is_of_another_home()
            return None
        with self._alone(), _undisturbed():
            return self._ended()

    def _is_of_another_home(self) -> None:
        """Without the journal nobody here knows which files are new. They are no work of the
        person, and to call them "not committed yet" would be wrong."""
        with self._alone():
            # It may have come to its end in this moment.
            if os.path.lexists(self._folder):
                raise Refused("ERR_RECONCILE_SWITCH", FOLDER)

    def _ended(self) -> Ended:
        told = read(self.journal, self.checkout)
        wanted = told.move
        now = [self._ref(ref.name) for ref in wanted.refs]
        self._unlock()
        if now == [ref.new for ref in wanted.refs]:
            self._end(told)
            return Ended(wanted.kind, FINISHED)
        self._unhang(self._ours(told))
        if now == [ref.old for ref in wanted.refs] and not self._has_left(wanted):
            try:
                self._through(told)
            except EvolveFailure as problem:
                if problem.code.startswith("ERR_RECONCILE"):
                    raise
                kept = problem.kept if isinstance(problem, Disturbed) else ()
                return Ended(wanted.kind, TAKEN_BACK, kept)
            return Ended(wanted.kind, FINISHED)
        # Somebody has moved the branch meanwhile, so nobody can say what the new state would be. Or
        # they stand on another one, and that one is not ours to change.
        return Ended(wanted.kind, TAKEN_BACK, self._back(told))

    def _has_left(self, wanted: Move) -> bool:
        """The person has gone to another branch with their own git. When this move makes the
        branch, the checkout stands on another one at first, so then the commit counts."""
        if branch_of(self._git) == wanted.head:
            return False
        makes_it = any(ref.name == TIP and ref.old is None for ref in wanted.refs)
        return not makes_it or self._git.commit() != wanted.old

    def _ours(self, told: Told) -> list[File]:
        """The files that a way back may touch. Where the person stands now, some of the new ones
        can be the right ones: `main` can have the release already."""
        if not self._has_left(told.move):
            return told.files
        held = self._git.entries(self._git.commit())
        return [one for one in told.files if held.get(one.path) == one.old]

    # ---------- there ----------

    def _through(self, told: Told) -> None:
        try:
            self._lay_out(told)
            self._tells("laid out")
            for one in told.files:
                self._forward(one, told)
                self._tells(f"file {one.path}")
            self._choose(told)
            self._tells("index")
            for one in told.files:
                # A program that had opened the old file writes into that one, whatever its name is.
                if self._is_strange(one):
                    self._was_written(one)
                # Somebody can have saved a file after it had been exchanged.
                if self._here(one, told) != one.new:
                    raise _Written(one.path)
            for folder in {(self.checkout / one.path).parent for one in told.files}:
                sync(folder)
            if self._has_left(told.move):
                raise Refused("ERR_STALE_SHOWN")
            self._move_refs(told.move)
        except (_Written, CoreError, OSError, EvolveFailure) as problem:
            raise self._gave_up(told, problem) from None
        self._tells("branch")
        # intentionally ignored: the new state stands, and to call that a failure would be wrong.
        # The next command finds the journal and cleans up.
        with contextlib.suppress(OSError, ArenaError, CoreError):
            self._end(told)

    def _gave_up(self, told: Told, problem: Exception) -> EvolveFailure:
        kept = self._back(told)
        if isinstance(problem, _Written):
            named = {plain_path(path): path for path in (problem.path, *kept)}
            return Disturbed(tuple(sorted(named.values())))
        if kept:
            return Disturbed(kept)
        if isinstance(problem, EvolveFailure):
            return problem
        if isinstance(problem, CoreError):
            return Refused("ERR_GIT", problem.message)
        assert isinstance(problem, OSError)
        return Refused("ERR_OVERLAY_FILE", str(problem.filename or FOLDER), problem.strerror or "")

    def _lay_out(self, told: Told) -> None:
        """Every new file, with its bytes on the disk, before the first old one is touched. So a
        full disk stops it while nothing has changed yet."""
        self._folder.mkdir(mode=0o700, exist_ok=True)
        (self._folder / ".gitignore").write_text("*\n", encoding="utf-8")
        kept, index = self._folder / INDEX, self._index_file()
        if not kept.exists() and index.exists() and self._index() == told.index:
            part = kept.with_name(INDEX + PART)
            part.unlink(missing_ok=True)
            write_synced(part, index.read_bytes(), 0o600)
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
        sync(self._folder)

    def _is_exchanged(self, one: File, told: Told) -> bool:
        """The other name has then what stood there, and that is not written over."""
        return one.new is not None and self._here(one, told) == one.new

    def _forward(self, one: File, told: Told) -> None:
        place = self.checkout / one.path
        here = self._here(one, told)
        if here == one.new:
            # An earlier try has come so far. It was stopped before it looked at what it had taken.
            if self._is_strange(one):
                self._was_written(one)
            return
        if here != one.old:
            raise _Written(one.path)
        if one.new is None:
            move(place, one.spare)
            if self._is_strange(one):
                self._was_written(one)
            self._remove_empty(place.parent)
            return
        if one.old is None:
            try:
                self._make_way(one, told)
                move(one.spare, place)
            except (FileExistsError, NotADirectoryError):
                raise _Written(one.path) from None
            return
        exchange(place, one.spare)
        if self._is_strange(one):
            self._was_written(one)

    def _was_written(self, one: File) -> NoReturn:
        # intentionally ignored: its folder is a file now, and the way back puts it beside its place
        with contextlib.suppress(OSError):
            self._give_back(one)
        raise _Written(one.path)

    def _make_way(self, one: File, told: Told) -> None:
        folder = (self.checkout / one.path).parent
        folder.mkdir(parents=True, exist_ok=True)
        if one.path in told.twins:
            spell(self.checkout, folder)

    def _is_strange(self, one: File) -> bool:
        """Under the other name is something that we have not written, and git has it nowhere."""
        return _of(one.spare, one.some) not in (None, one.old, one.new)

    def _give_back(self, one: File) -> None:
        """What somebody has written gets its place again. When they save once more in the same
        moment, the newest one gets it."""
        if one.new is None:
            self._hang_back(one)
            return
        place, given = self.checkout / one.path, _of(one.spare, one.some)
        exchange(place, one.spare)
        while self._is_strange(one) and (newer := _of(one.spare, one.some)) != given:
            exchange(place, one.spare)
            if _of(one.spare, one.some) == given:
                one.spare.unlink()  # They have written over that one themselves.
                return
            given = newer

    def _hang_back(self, one: File) -> bool:
        """False: something else is there now, and this one stands beside it."""
        place = self.checkout / one.path
        place.parent.mkdir(parents=True, exist_ok=True)
        try:
            move(one.spare, place)
        except FileExistsError:
            self._beside(one)
            return False
        return True

    def _beside(self, one: File, given: Path | None = None) -> None:
        """Somebody has written two versions of it, and none of them is lost."""
        name = one.path
        if way := self._blocked(name):
            name = f"{way}-{name.removeprefix(f'{way}/').replace('/', '-')}"
        for number in count(1):
            more = "" if number == 1 else f"-{number}"
            place = self.checkout / f"{name}.{SECOND}{more}"
            place.parent.mkdir(parents=True, exist_ok=True)
            try:
                move(given or one.spare, place)
            except FileExistsError:
                # intentionally ignored: that name is taken, and the next number is tried
                continue
            return

    def _lay(self, one: File, entry: Entry, data: bytes) -> None:
        """Whole or not at all, so what stands under this name is never the half of a file."""
        if self._is_strange(one):
            self._beside(one)
        one.spare.unlink(missing_ok=True)
        part = one.spare.with_name(one.spare.name + PART)
        part.unlink(missing_ok=True)
        write(part, entry, data)
        part.rename(one.spare)

    # ---------- the index and the branch ----------

    def _index(self) -> str:
        return hashlib.sha256(self._git.ask("ls-files", "--stage", "-z")).hexdigest()

    def _index_file(self) -> Path:
        words = ("rev-parse", "--path-format=absolute", "--git-path", "index")
        return Path(self._git.line(*words))

    def _is_chosen(self, told: Told) -> bool:
        return self._index() == _index_of(self._git.entries(told.move.new))

    def _choose(self, told: Told) -> None:
        if self._is_chosen(told):
            return
        if self._index() != told.index:
            raise Refused("ERR_HUMAN_DRIFT_INDEX")
        self._git.ask("read-tree", told.move.new)

    def _choose_back(self, told: Told) -> None:
        """The index of the person comes back byte for byte, in the way of git: under the name of
        its lock first."""
        kept, index = self._folder / INDEX, self._index_file()
        if not self._is_chosen(told) or not kept.exists():
            return
        if self._index() == _index_of(self._git.entries(self._git.commit())):
            return  # It is the one of the commit on which the person stands now.
        lock = _lock_of(index)
        try:
            os.link(kept, lock)
            lock.rename(index)
        except OSError as problem:
            raise Refused("ERR_RECONCILE_INDEX", problem.strerror or "") from None

    def _unlock(self) -> None:
        """A stop between those two steps leaves the lock, and then no git works here any more. It
        is ours when it is the very file that we have kept."""
        kept, lock = self._folder / INDEX, _lock_of(self._index_file())
        if kept.exists() and lock.exists() and lock.samefile(kept):
            lock.unlink()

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

    def _end(self, told: Told) -> None:
        """The branch says the new state, so there is nothing left that could go wrong. The checkout
        goes on it when it has its files. After a kill the person can have put others there."""
        wanted = told.move
        head = HEADS + wanted.head
        is_there = branch_of(self._git) == wanted.head
        if not is_there and not self._has_left(wanted) and self._is_chosen(told):
            self._git.ask("symbolic-ref", "-m", f"overlay {wanted.kind}", "HEAD", head)
            self._tells("head")
        self._clean(told)

    def _clean(self, told: Told) -> None:
        for one in told.files:
            # Written after the last look, by a program that had the old file open.
            if self._is_strange(one):
                self._beside(one)
        remove_tree(self._folder)
        self._tells("cleaned")
        self.journal.unlink()

    # ---------- and back ----------

    def _back(self, told: Told) -> tuple[str, ...]:
        """Every file that is the new one becomes the old one again. The others are not ours."""
        kept: dict[str, str] = {}
        for one in reversed(self._ours(told)):
            try:
                if not self._undone(one, told):
                    # Of two names for one file the old one stays: that state is there again.
                    kept[plain_path(one.path)] = one.path
            except OSError as problem:
                raise Refused("ERR_RECONCILE_FILE", one.path, problem.strerror or "") from None
            self._tells(f"back {one.path}")
        self._choose_back(told)
        self._clean(told)
        return tuple(sorted(kept.values()))

    def _undone(self, one: File, told: Told) -> bool:
        place, here = self.checkout / one.path, self._here(one, told)
        if here == one.new and one.path in told.there and _of(one.spare, one.some) is None:
            return True  # It was that before we came, and we have not touched it.
        if here == one.old:
            if one.old is None:
                # A folder on the way to it can be there already, in the place of an old file.
                self._remove_empty(place.parent)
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
        if one.new is None and one.path in told.twins and os.path.lexists(place):
            return False  # Somebody has written it under the letters of the new state.
        if self._blocked(one.path):
            return False  # Theirs stands where its folder was. What it said is in git.
        self._old_again(one)
        if one.new is None:
            self._make_way(one, told)
            return self._hang_back(one)
        exchange(place, one.spare)
        if self._is_strange(one):
            self._give_back(one)
            return False
        return True

    def _old_again(self, one: File) -> None:
        """The old file is beside its place. Where it is not, git has it."""
        assert one.old is not None
        if _of(one.spare, one.old) == one.old:
            return
        [(_, data)] = self._git.blobs([one.old.blob])
        self._lay(one, one.old, data)

    def _unhang(self, files: list[File]) -> None:
        """A stop inside an exchange, on a disk that needs three steps for it."""
        for one in files:
            aside = one.spare.with_name(one.spare.name + ASIDE)
            if not os.path.lexists(aside):
                continue
            if not os.path.lexists(one.spare):
                aside.rename(one.spare)
                continue
            try:
                move(aside, self.checkout / one.path)
            except (FileExistsError, FileNotFoundError, NotADirectoryError):
                # Somebody has written there meanwhile, and theirs stays. What git has goes.
                if _of(aside, one.some) in (one.old, one.new):
                    aside.unlink()
                else:
                    self._beside(one, aside)

    # ---------- small things ----------

    def _here(self, one: File, told: Told) -> Entry | None:
        found = stands(self.checkout, one.path, one.some)
        if found is not None and one.path in told.twins and not is_named(self.checkout, one.path):
            return None  # The disk has shown the other one.
        if found == OTHER and one.path in told.folders and is_folder(self.checkout / one.path):
            return None  # The files in it have a line of their own.
        if found == OTHER and self._is_behind_a_link(one, told):
            return None  # It would be a file of the folder to which that link leads.
        return found

    def _is_behind_a_link(self, one: File, told: Told) -> bool:
        """A folder on the way was a link, or becomes one, and that link stands there now."""
        ways = {str(way) for way in PurePosixPath(one.path).parents}
        links = (way for way in told.files if way.path in ways)
        return any(
            entry is not None and entry.mode == LINK and entry == self._here(way, told)
            for way in links
            for entry in (way.old, way.new)
        )

    def _blocked(self, path: str) -> str | None:
        """A file on the way to this one, where a folder would have to be."""
        ways = [str(way) for way in PurePosixPath(path).parents][-2::-1]
        there = (way for way in ways if os.path.lexists(self.checkout / way))
        return next((way for way in there if not (self.checkout / way).is_dir()), None)

    def _ref(self, name: str) -> str | None:
        found = self._git.line("for-each-ref", "--format=%(objectname)", name)
        return found or None

    def _remove_empty(self, folder: Path) -> None:
        """Git knows no empty folder, so one that holds nothing any more goes too. Behind a link it
        is a folder of another place."""
        way = folder
        while way != self.checkout:
            if way.is_symlink():
                return
            way = way.parent
        while folder != self.checkout:
            try:
                folder.rmdir()
            except (FileNotFoundError, NotADirectoryError):
                pass  # intentionally ignored: it was never made, and the one above it can be
            except OSError:
                return  # Something is in it that is not ours.
            folder = folder.parent


class Disturbed(Refused):
    """Somebody has written files while they were changed. Theirs stay, and nothing else has."""

    def __init__(self, kept: tuple[str, ...]) -> None:
        super().__init__("ERR_HUMAN_DRIFT", *kept)
        self.kept = kept


def _lock_of(index: Path) -> Path:
    return index.with_name(f"{index.name}.lock")


def _index_of(tree: Mapping[str, Entry]) -> str:
    """The digest of an index that holds exactly this tree, in the order of git."""
    lines = sorted((os.fsencode(path), entry) for path, entry in tree.items())
    text = b"".join(
        b"%s %s 0\t%s\0" % (entry.mode.encode(), entry.blob.encode(), path) for path, entry in lines
    )
    return hashlib.sha256(text).hexdigest()


def _of(place: Path, like: Entry) -> Entry | None:
    return stands(place.parent, place.name, like)


def _is_laid(one: File) -> bool:
    return one.new is not None and _of(one.spare, one.new) == one.new


def _raw(lines: list[str]) -> bytes:
    return "\n".join(lines).encode()
