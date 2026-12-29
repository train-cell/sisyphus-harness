"""Upgrade and rollback of an installation (plan section 16.6, Appendix A "Migration contract").

    python3.12 lifecycle.py upgrade --place FOLDER --archive A --sums S [--resume]
    python3.12 lifecycle.py rollback --place FOLDER [--keep-data] [--yes]

Every check comes first: the sums, the archive, a kernel that runs, a newer or a damaged ledger, the
free space. Then the journal says what will be made, and the steps run: a backup of the ledger, the
new version in its folder, a trial on a copy, the switch of one link, the migration.

The switch divides the work. Whatever is cut off before it has changed nothing: what was begun is
removed, and `--resume` begins anew, because the person may have worked with the old version since.
Whatever is cut off after it goes on from there. `rollback` takes an unfinished upgrade back.

The home is locked from the first check until the new kernel starts, so no kernel starts between.
"""

# ruff: noqa: E402
from __future__ import annotations

import sys

# As in installer.py: nothing is left in the folder in which the files of the release lie.
sys.dont_write_bytecode = True

import argparse
import os
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

import needs  # noqa: F401 - before the others: it stops an older Python in words
from archive import Entry, Release, entries, private_copy, release_facts
from contents import Refused
from copies import (
    answers_since,
    approvals_that_end,
    changes,
    copy_whole,
    damage,
    in_words,
    is_same_file,
    keep,
    lost_contents,
    newest_migration,
    put_back,
    size_of,
)
from durable import read_json, write_json
from home import CREATED, LEDGER, HomeLock, hold, is_same
from installer import (
    RESERVE,
    Runtimes,
    check_platform,
    find_runtimes,
    home_of,
    say,
    stamp,
    unpack_version,
)
from journal import (
    ROLLBACK,
    UPGRADE,
    Journal,
    checked,
    clear_left,
    end_journal,
    read_journal,
    write_journal,
)
from place import (
    CURRENT,
    PREVIOUS,
    RECEIPT,
    VERSIONS,
    as_numbers,
    held,
    is_installation,
    new_staging,
    point,
    sweep,
    target_of,
)

KERNEL = Path("bin") / "harness-kernel"
TRIAL_LIMIT_S = 600
# A kernel that was told to start waits so long for the lock of a home (`HOLDER_WAIT` in cli.rs).
KERNEL_WAITS_S = 5.5
# What a socket of the kernel may have in its path (`MAX_SOCKET_PATH` in server.rs), and its name.
LONGEST_SOCKET = 103
SOCKET = Path("run") / "kernel.sock"
# So many answers are named one by one before a rollback.
MOST_ANSWERS = 10
BROKEN = (OSError, sqlite3.Error, subprocess.SubprocessError)


def _new_copy(home: Path, word: str) -> Path:
    """The name of a copy that nobody has yet. It says when, and `secrets` makes it the only one."""
    moment = stamp().replace("-", "").replace(":", "")
    return home / LEDGER.parent / f"ledger-{word}-{moment}-{secrets.token_hex(4)}.sqlite"


def _new_trial() -> Path:
    """A folder that is short enough for a socket and that only this user enters."""
    name = f"sisy-try-{secrets.token_hex(4)}"
    for folder in (Path(tempfile.gettempdir()).absolute(), Path("/tmp")):
        if len(os.fsencode(folder / name / SOCKET)) <= LONGEST_SOCKET and os.access(
            folder, os.W_OK
        ):
            return folder / name
    raise Refused("ERR_TRIAL", "no folder for temporary files has a path that is short enough")


def _schema_of(place: Path, version: str) -> int:
    found = read_json(place / VERSIONS / version / "release.json").get("program_schema")
    if not isinstance(found, int):
        raise Refused("ERR_RELEASE", f"{version} does not say which ledger it knows")
    return found


def is_complete(folder: Path) -> bool:
    return (
        (folder / KERNEL).is_file()
        and (folder / ".venv" / "bin" / "python").exists()
        and (folder / "release.json").is_file()
    )


def _open_place(place: Path) -> Path:
    place = place.resolve()
    if not is_installation(place):
        raise Refused("ERR_NOT_INSTALLED", f"no installation in {place}: install first")
    return place


def _lock_home(home: Path) -> HomeLock | None:
    """The lock of the home, for this work. A home that is not there yet has no kernel."""
    return hold(home) if home.is_dir() else None


# --- the kernels that this program starts ---------------------------------------------------------


def _open_once(kernel: Path, home: Path) -> str | None:
    """The kernel opens the home, brings the ledger to its schema and ends, because its input is
    closed from the beginning. It needs no secret for that, so it gets the store that has none.
    Returns why it did not work, or None."""
    command = [str(kernel), "--app-home", str(home), "--stop-when-stdin-closes"]
    done = subprocess.run(
        [*command, "--idle-exit", "1", "--secret-store", "vault"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        errors="replace",
        timeout=TRIAL_LIMIT_S,
        check=False,
    )
    return None if done.returncode == 0 else done.stderr.strip()[-400:] or f"exit {done.returncode}"


# --- upgrade --------------------------------------------------------------------------------------


def upgrade(
    place: Path, archive: Path, sums: Path, app_home: Path | None, *, resume: bool = False
) -> list[str]:
    """Moves the installation to the version of the archive. Every step reads a private copy of the
    archive, checked against its sum while it was copied. Returns what the person has to know."""
    place = _open_place(place)
    with private_copy(archive, sums) as (copy, digest), held(place):
        found = entries(copy)
        release = release_facts(copy)
        check_platform(release.platform)
        journal = read_journal(place)
        _check_resume(journal, resume, release, digest)
        home = _home_for(place, app_home, journal)
        with _Hands(home) as hands:
            if journal is not None and target_of(place, CURRENT) != journal.new:
                _undo(place, journal)
                journal = None
            if journal is None:
                runtimes = find_runtimes(os.environ.get("PATH"))
                journal = _check_and_begin(place, home, found, release, digest)
                try:
                    _before_the_switch(place, copy, release, runtimes, journal)
                except (Refused, *BROKEN) as error:
                    _undo(place, journal)
                    told = _in_words(error)
                    why = f"{told.message}; nothing was changed, {journal.old} runs as before"
                    raise Refused(told.code, why) from error
            return _after_the_switch(place, release, journal, hands)


class _Hands:
    """The lock of the home, that is given to the new kernel for a moment and taken again."""

    def __init__(self, home: Path) -> None:
        self.home = home
        self._lock: HomeLock | None = None

    def __enter__(self) -> _Hands:
        self._lock = _lock_home(self.home)
        return self

    def __exit__(self, *_: object) -> None:
        self.let_go()

    def let_go(self) -> None:
        if self._lock is not None:
            self._lock.let_go()
            self._lock = None

    def take(self) -> None:
        self._lock = _lock_home(self.home)


def _in_words(error: BaseException) -> Refused:
    if isinstance(error, Refused):
        return error
    codes = {OSError: "ERR_DISK", sqlite3.Error: "ERR_LEDGER"}
    code = next((code for kind, code in codes.items() if isinstance(error, kind)), "ERR_KERNEL")
    return Refused(code, str(error))


def _check_resume(journal: Journal | None, resume: bool, release: Release, digest: str) -> None:
    if journal is None:
        if resume:
            raise Refused("ERR_JOURNAL", "there is no unfinished upgrade: run without --resume")
        return
    if journal.kind == ROLLBACK:
        raise Refused("ERR_JOURNAL", "a rollback is unfinished: run rollback again")
    if not resume:
        raise Refused(
            "ERR_JOURNAL",
            f"an upgrade to {journal.new} is unfinished: run it again with --resume, "
            "or take it back with rollback",
        )
    if (journal.new, journal.archive_sha256) != (release.version, digest):
        raise Refused(
            "ERR_JOURNAL",
            f"the unfinished upgrade to {journal.new} was begun with another archive: "
            "resume it with that one, or take it back with rollback",
        )


def _home_for(place: Path, given: Path | None, journal: Journal | None) -> Path:
    """The home of this work. One that was named and has no ledger is a wrong name: an upgrade that
    believes it would leave the real one without a backup."""
    if journal is not None:
        if given is not None and not is_same(given, Path(journal.app_home)):
            raise Refused("ERR_JOURNAL", f"the unfinished work is on {journal.app_home}")
        return Path(journal.app_home)
    # From the root, because the journal is read from another folder later. Its links stay as they
    # are: behind them the path can be longer than a socket allows, and the program never uses it.
    home = home_of(place, given, os.environ).absolute()
    if given is not None and not (home / CREATED).is_file():
        raise Refused(
            "ERR_NO_HOME",
            f"{home} holds no data of this program. Leave --app-home out when it was never started",
        )
    return home


def _check_and_begin(
    place: Path, home: Path, found: list[Entry], release: Release, digest: str
) -> Journal:
    """Every refusal of an upgrade, before the first change. Then the journal. The caller holds the
    place and the home."""
    old = target_of(place, CURRENT)
    if old is None:
        raise Refused("ERR_NOT_INSTALLED", f"no version runs in {place}: install first")
    if old == release.version:
        raise Refused("ERR_ALREADY", f"{old} is already the running version")
    if as_numbers(release.version) < as_numbers(old):
        raise Refused(
            "ERR_OLDER",
            f"{release.version} is older than {old}: rollback leads to an older version",
        )
    ledger = home / LEDGER
    has_ledger = ledger.is_file() and ledger.stat().st_size > 0
    if not has_ledger and (home / CREATED).is_file():
        raise Refused(
            "ERR_LEDGER",
            f"the ledger of {home} is gone, and it is not replaced by an empty one: "
            "put a copy of it back first",
        )
    if has_ledger:
        newest = newest_migration(ledger)
        if newest > release.program_schema:
            raise Refused(
                "ERR_NEWER_LEDGER",
                f"the ledger has migration {newest}, this program knows up to "
                f"{release.program_schema}: a newer program made it",
            )
        wrong = damage(ledger)
        if wrong is not None:
            raise Refused(
                "ERR_LEDGER", f"the ledger is damaged ({wrong}): put a copy of it back first"
            )
    trial = _new_trial() if has_ledger else None
    _check_space(place, ledger if has_ledger else None, trial, found)
    journal = Journal(
        kind=UPGRADE,
        old=old,
        new=release.version,
        app_home=str(home),
        archive_sha256=digest,
        previous=target_of(place, PREVIOUS),
        backup=str(_new_copy(home, f"backup-{old}")) if has_ledger else None,
        trial=str(trial) if trial is not None else None,
    )
    write_journal(place, journal)
    return journal


def _check_space(place: Path, ledger: Path | None, trial: Path | None, found: list[Entry]) -> None:
    """The room on each disk that is written to: the program, the backup with the copy that a
    migration makes of its own, and the trial with the same."""
    needed: dict[int, tuple[Path, int]] = {}

    def add(folder: Path, size: int) -> None:
        device = folder.stat().st_dev
        first, sum_ = needed.get(device, (folder, RESERVE))
        needed[device] = (first, sum_ + size)

    add(place, sum(entry.size + 4096 for entry in found))
    if ledger is not None and trial is not None:
        add(ledger.parent, 3 * size_of(ledger))
        add(trial.parent, 3 * size_of(ledger))
    for folder, size in needed.values():
        free = shutil.disk_usage(folder).free
        if free < size:
            raise Refused("ERR_NO_SPACE", f"{size} bytes are needed at {folder}, {free} are free")


def _before_the_switch(
    place: Path, copy: Path, release: Release, runtimes: Runtimes, journal: Journal
) -> None:
    ledger = Path(journal.app_home) / LEDGER
    if journal.backup is not None:
        copy_whole(ledger, Path(journal.backup))
    unpack_version(copy, place / VERSIONS / release.version, new_staging(place), runtimes)
    if journal.backup is not None and journal.trial is not None:
        _try_on_a_copy(place, release, Path(journal.backup), Path(journal.trial))
    # Both are one rename each. After the second one the new version is installed.
    point(place, PREVIOUS, journal.old)
    point(place, CURRENT, journal.new)


def _try_on_a_copy(place: Path, release: Release, backup: Path, trial: Path) -> None:
    """The new program opens a copy of the backup, and that copy must have the new schema."""
    trial.mkdir(mode=0o700)
    try:
        ledger = trial / LEDGER
        ledger.parent.mkdir(mode=0o700)
        shutil.copyfile(backup, ledger)
        ledger.chmod(0o600)
        why = _open_once(place / VERSIONS / release.version / KERNEL, trial)
        if why is not None:
            raise Refused("ERR_TRIAL", f"the new version did not open a copy of the ledger: {why}")
        seen, wrong = newest_migration(ledger), damage(ledger)
        if wrong is not None or seen != release.program_schema:
            raise Refused(
                "ERR_TRIAL",
                f"a copy of the ledger did not become what the new version wants: it has migration "
                f"{seen} of {release.program_schema}, {wrong or 'and it is not damaged'}",
            )
    finally:
        shutil.rmtree(trial)


def _undo(place: Path, journal: Journal) -> None:
    """Takes back what was begun before the switch. The old version and the ledger were not touched,
    so everything that the journal names can go."""
    clear_left(journal)
    point(place, PREVIOUS, journal.previous if journal.previous != journal.new else None)
    _retire(place, journal.new)
    sweep(place)
    if journal.backup is not None:
        Path(journal.backup).unlink(missing_ok=True)
    end_journal(place)


def _retire(place: Path, version: str) -> None:
    """Removes a version that must not run any more: its kernel first, whatever happens then."""
    folder = place / VERSIONS / version
    (folder / KERNEL).unlink(missing_ok=True)
    shutil.rmtree(folder, ignore_errors=True)


def _after_the_switch(place: Path, release: Release, journal: Journal, hands: _Hands) -> list[str]:
    """The new kernel opens the real home once, and the ledger is looked at. The lock is free while
    that kernel starts, and another one can be faster: only what the ledger says counts."""
    ledger = Path(journal.app_home) / LEDGER
    clear_left(journal)
    if ledger.is_file():
        hands.let_go()
        try:
            why = _open_once(place / CURRENT / KERNEL, Path(journal.app_home))
        except BROKEN as error:
            why = str(error)
        try:
            hands.take()
        except Refused as error:
            if newest_migration(ledger) != release.program_schema:
                raise Refused(
                    "ERR_KERNEL_RUNNING",
                    f"{journal.new} is installed, and the ledger is not migrated yet, because "
                    f"another kernel was faster: {error.message} with --resume",
                ) from error
        else:
            seen = newest_migration(ledger) if damage(ledger) is None else None
            if why is not None or seen != release.program_schema:
                raise _go_back_after(place, journal, why or f"the ledger has migration {seen}")
    receipt = {
        "version": release.version,
        "archive_sha256": journal.archive_sha256,
        "installed_utc": stamp(),
        "previous": journal.old,
        "app_home": journal.app_home,
        "backup": journal.backup,
        "kept": journal.kept,
    }
    write_json(place / RECEIPT, receipt)
    end_journal(place)
    if journal.backup is None:
        return [f"there was no data in {journal.app_home} yet, so there is no backup"]
    return [f"the ledger as it was before is in {journal.backup}"]


def _go_back_after(place: Path, journal: Journal, why: str) -> Refused:
    """The new version did not open the home: the old one runs again. The ledger is replaced only
    when the old version cannot read it as it is now, and then it is kept beside the other one."""
    ledger = Path(journal.app_home) / LEDGER
    journal.keeps_data = _reads(ledger, _schema_of(place, journal.old))
    text = f"the new version did not open the ledger: {why}"
    if journal.backup is None and not journal.keeps_data:
        return Refused(
            "ERR_MIGRATION",
            f"{text}; there is no ledger of {journal.old} to go back to, so {journal.new} stays: "
            "run the upgrade again with --resume",
        )
    kept = _give_back(place, journal)
    _retire(place, journal.new)
    if journal.backup is not None:
        # The ledger is the one of before, or the backup has become it: a second copy helps nobody.
        Path(journal.backup).unlink(missing_ok=True)
    end_journal(place)
    where = "".join(f"; the ledger as it was then is in {name}" for name in kept)
    if kept:
        # The kernel sees that the ledger came back (`approvals.mark`), and lets no yes work twice.
        where += (
            "; all open approvals end, also a yes that was not used yet, and no paired device acts "
            "for you until you say so again. A run that goes on asks again"
        )
    return Refused("ERR_MIGRATION", f"{text}; {journal.old} runs again{where}")


def _give_back(place: Path, journal: Journal) -> list[str]:
    """The ledger that the old version can read, and then the old version. In this order a cut off
    work leaves the new version with an older ledger, which it can read. Returns the copies of the
    ledgers that were replaced."""
    if not journal.keeps_data:
        _keep_and_put_back(place, journal, Path(journal.app_home) / LEDGER)
    point(place, CURRENT, journal.old)
    point(place, PREVIOUS, journal.previous if journal.previous != journal.new else None)
    return [name for name in journal.kept if Path(name).exists()]


def _keep_and_put_back(place: Path, journal: Journal, ledger: Path) -> None:
    backup = Path(str(journal.backup))
    if not backup.is_file():
        raise Refused(
            "ERR_NO_BACKUP", f"the backup {backup} is gone: there is nothing to give back"
        )
    wrong = damage(backup)
    if wrong is not None:
        raise Refused("ERR_NO_BACKUP", f"the backup {backup} is damaged: {wrong}")
    if ledger.is_file():
        if journal.kept and is_same_file(backup, ledger):
            return
        # A new name each time, and written down first: after a kill nobody knows whether the ledger
        # of now is still the one that was kept then.
        kept = _new_copy(Path(journal.app_home), "before-rollback")
        journal.kept.append(str(kept))
        write_journal(place, journal)
        keep(ledger, kept)
    put_back(backup, ledger)


def _reads(ledger: Path, schema: int) -> bool:
    """Whether a program that knows migrations up to `schema` can open this ledger."""
    if not ledger.is_file():
        return False
    return damage(ledger) is None and newest_migration(ledger) <= schema


# --- rollback -------------------------------------------------------------------------------------


def rollback(
    place: Path, app_home: Path | None, *, keeps_data: bool = False, confirmed: bool = False
) -> list[str]:
    """Gives back the previous version and its ledger. Without a yes it names what would be lost.
    Returns what the person has to know."""
    place = _open_place(place)
    with held(place):
        journal = read_journal(place)
        if journal is not None and journal.kind == UPGRADE:
            if target_of(place, CURRENT) != journal.new:
                with _Hands(_home_for(place, app_home, journal)):
                    _undo(place, journal)
                return [f"the unfinished upgrade to {journal.new} was taken back"]
            journal.kind = ROLLBACK
        if journal is None:
            journal = _from_the_receipt(place, app_home)
        else:
            _home_for(place, app_home, journal)
        journal.keeps_data = keeps_data
        with _Hands(Path(journal.app_home)):
            if target_of(place, CURRENT) == journal.old:
                # Cut off after its last step that counts. The ledger is the one of the old version,
                # and the person may have worked on it since: it is not touched again.
                return _finish(place, journal)
            return _roll_back(place, journal, confirmed)


def _from_the_receipt(place: Path, app_home: Path | None) -> Journal:
    if not (place / RECEIPT).is_file():
        raise Refused("ERR_NO_PREVIOUS", "nothing says which version was here before")
    receipt = read_json(place / RECEIPT)
    if receipt.get("rolled_back_from"):
        raise Refused(
            "ERR_ROLLED_BACK",
            f"this installation went back from {receipt['rolled_back_from']} already: "
            "there is one step back, and it is done",
        )
    old, new = receipt.get("previous"), target_of(place, CURRENT)
    if not isinstance(old, str) or new is None or new != receipt.get("version"):
        raise Refused("ERR_NO_PREVIOUS", "there is no version to go back to")
    home, backup = str(receipt.get("app_home")), receipt.get("backup")
    if app_home is not None and not is_same(app_home, Path(home)):
        raise Refused(
            "ERR_NO_HOME",
            f"the upgrade was made with the data in {home}: its backup belongs there, "
            f"not into {app_home}",
        )
    journal = Journal(
        kind=ROLLBACK, old=old, new=new, app_home=home, backup=str(backup) if backup else None
    )
    return checked(journal, place / RECEIPT)


def _roll_back(place: Path, journal: Journal, confirmed: bool) -> list[str]:
    if not is_complete(place / VERSIONS / journal.old):
        raise Refused("ERR_NO_PREVIOUS", f"{journal.old} is not complete any more")
    ledger, schema = Path(journal.app_home) / LEDGER, _schema_of(place, journal.old)
    can_stay = not ledger.is_file() or _reads(ledger, schema)
    if (journal.keeps_data or journal.backup is None) and not can_stay:
        raise Refused(
            "ERR_NEWER_LEDGER",
            f"{journal.old} cannot read the ledger as it is now"
            + ("" if journal.backup is None else ": go back without --keep-data"),
        )
    if journal.backup is None:
        journal.keeps_data = True
    if not confirmed:
        raise Refused("ERR_CONFIRM", _what_is_lost(journal, ledger, can_stay))
    write_journal(place, journal)
    clear_left(journal)
    _give_back(place, journal)
    return _finish(place, journal)


def _finish(place: Path, journal: Journal) -> list[str]:
    """What is left of a rollback when the old version has its link back."""
    clear_left(journal)
    would_migrate = _would_migrate(place, journal)
    # Nothing of the new version may start on this ledger again: it would migrate it once more. A
    # kernel that was started before the switch and still waits for the lock gives up meanwhile.
    _retire(place, journal.new)
    if would_migrate:
        time.sleep(KERNEL_WAITS_S)
    receipt = {
        "version": journal.old,
        "installed_utc": stamp(),
        "rolled_back_from": journal.new,
        "app_home": journal.app_home,
        "backup": journal.backup,
        "kept": journal.kept,
    }
    write_json(place / RECEIPT, receipt)
    end_journal(place)
    kept = [name for name in journal.kept if Path(name).exists()]
    if not kept:
        return ["your data stayed as it is"]
    return [f"the ledger as it was before the rollback is in {name}" for name in kept]


def _would_migrate(place: Path, journal: Journal) -> bool:
    try:
        return _schema_of(place, journal.new) > _schema_of(place, journal.old)
    except (Refused, OSError):
        # It is removed already, by a rollback that was cut off a moment ago or a month ago.
        return True


def _what_is_lost(journal: Journal, ledger: Path, can_stay: bool) -> str:
    """What the person hears before the yes. Nothing is changed here."""
    if journal.keeps_data:
        return (
            f"{journal.old} would run again, and your data would stay as it is.\n"
            "run again with --yes"
        )
    backup = Path(str(journal.backup))
    lines = [f"{journal.old} would run again, with the ledger as it was before the upgrade."]
    try:
        found = changes(backup, ledger) if ledger.is_file() else ["the ledger is not there now"]
        lines.append(
            "What was done since then would be lost:" if found else "Nothing was done since."
        )
        if known := in_words(found):
            lines.append(f"  {', '.join(known)}. Table by table:")
        lines += [f"  {item}" for item in found]
        gone = lost_contents(backup, Path(journal.app_home) / "store" / "blobs")
        if gone:
            lines.append(f"{gone} contents of then were thrown away since and do not come back.")
        lines += _about_approvals(backup, ledger)
    except sqlite3.Error as error:
        lines.append(f"The ledger of now does not read ({error}), so nobody can say what is lost.")
    lines.append("Files outside of the ledger stay as they are: notes, settings, keys and parts.")
    lines.append("The ledger of now is kept beside the other one.")
    if can_stay and ledger.is_file():
        lines.append(f"{journal.old} can read the ledger of now: with --keep-data nothing is lost.")
    return "\n".join([*lines, "run again with --yes"])


def _about_approvals(backup: Path, ledger: Path) -> list[str]:
    """The answers that go with the ledger of now, and what the kernel does when it sees a ledger
    that came back (`approvals.mark`)."""
    if not ledger.is_file():
        return []
    lines = []
    answers = answers_since(backup, ledger)
    if answers:
        number = "1 question" if len(answers) == 1 else f"{len(answers)} questions"
        lines.append(f"You have answered {number} since then, and the answers would be lost:")
        lines += [f"  {answer}: {asked}" for answer, asked in answers[:MOST_ANSWERS]]
        if len(answers) > MOST_ANSWERS:
            lines.append(f"  and {len(answers) - MOST_ANSWERS} more")
    if ledger.with_name("approvals.mark").is_file():
        waiting, devices = approvals_that_end(ledger)
        lines.append(
            f"All open approvals end ({waiting} now), and no paired device acts for you any more "
            f"({devices} now) until you say so again: the owner's approval mark is kept, so that "
            "no yes works twice."
        )
    return lines


# --- the command line -----------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="lifecycle.py")
    commands = parser.add_subparsers(dest="command", required=True)
    up = commands.add_parser("upgrade", help="move the installation to a newer release")
    up.add_argument("--place", type=Path, required=True)
    up.add_argument("--archive", type=Path, required=True)
    up.add_argument("--sums", type=Path, required=True, help="the file SHA256SUMS")
    up.add_argument("--app-home", type=Path, help="the folder of your data")
    up.add_argument("--resume", action="store_true", help="go on with one that was cut off")
    back = commands.add_parser("rollback", help="give back the version of before the upgrade")
    back.add_argument("--place", type=Path, required=True)
    back.add_argument("--app-home", type=Path, help="the folder of your data")
    back.add_argument("--keep-data", action="store_true", help="only the program goes back")
    back.add_argument("--yes", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "upgrade":
            for line in upgrade(
                args.place, args.archive, args.sums, args.app_home, resume=args.resume
            ):
                print(line)
            print(f"upgraded to {target_of(args.place, CURRENT)}")
            return 0
        for line in rollback(
            args.place, args.app_home, keeps_data=args.keep_data, confirmed=args.yes
        ):
            print(line)
        print(f"{target_of(args.place, CURRENT)} runs now")
        return 0
    except Refused as error:
        return say(error, 3 if error.code == "ERR_CONFIRM" else 2)
    except BROKEN as error:
        return say(_in_words(error))
    except KeyboardInterrupt:
        return say(Refused("ERR_CUT_OFF", "stopped in the middle: `rollback` takes it back"), 130)


if __name__ == "__main__":
    raise SystemExit(main())
