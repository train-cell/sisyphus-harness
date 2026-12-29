"""Copies of the ledger: the backup before an upgrade, the way back, and what lies between the two
(plan section 16.6, Appendix A "Migration contract", review points 9 to 13).

The caller holds the lock of the home, so no kernel writes meanwhile. A kernel leaves its last
commits in the file beside the ledger (`-wal`), and SQLite reads both together.
"""

from __future__ import annotations

import filecmp
import hashlib
import shutil
import sqlite3
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from contents import Refused
from durable import flush, take_the_name

SIDE_FILES = ("-wal", "-shm")


@contextmanager
def reading(ledger: Path) -> Iterator[sqlite3.Connection]:
    """The ledger, only to be read. Nothing is made beside it when there is nothing beside it."""
    has_wal = ledger.with_name(ledger.name + "-wal").exists()
    # As a URI, because a `?`, a `#` or a `%` in the name of a folder is no part of the address.
    address = ledger.absolute().as_uri() + ("?mode=ro" if has_wal else "?mode=ro&immutable=1")
    db = sqlite3.connect(address, uri=True)
    try:
        yield db
    finally:
        db.close()


def newest_migration(ledger: Path) -> int:
    """The newest migration that a ledger has. Refused when it does not read as a ledger."""
    try:
        with reading(ledger) as db:
            found = db.execute("SELECT max(version) FROM schema_migrations").fetchone()[0]
    except sqlite3.Error as error:
        raise Refused("ERR_LEDGER", f"{ledger} does not read as a ledger: {error}") from error
    if not isinstance(found, int):
        raise Refused("ERR_LEDGER", f"{ledger} does not say which program made it")
    return found


def damage(ledger: Path) -> str | None:
    """What SQLite finds wrong with the file, or None. A damaged index is damage too."""
    try:
        with reading(ledger) as db:
            found = str(db.execute("PRAGMA integrity_check(1)").fetchone()[0])
    except sqlite3.Error as error:
        return str(error)
    return None if found == "ok" else found.splitlines()[0]


def size_of(ledger: Path) -> int:
    """The ledger and what waits beside it."""
    files = [ledger, *(ledger.with_name(ledger.name + side) for side in SIDE_FILES)]
    return sum(path.stat().st_size for path in files if path.exists())


def copy_whole(ledger: Path, final: Path) -> None:
    """A consistent copy that only its owner reads. It has its name when it is whole, checked and on
    the drive."""
    partial = final.with_name(final.name + ".partial")
    partial.unlink(missing_ok=True)
    try:
        with reading(ledger) as db:
            db.execute("VACUUM INTO ?", (str(partial),))
        partial.chmod(0o600)
        found = damage(partial)
        if found is not None:
            raise Refused("ERR_BACKUP", f"the copy of the ledger is damaged: {found}")
        take_the_name(partial, final)
    except (sqlite3.Error, OSError) as error:
        raise Refused("ERR_BACKUP", f"the ledger could not be copied: {error}") from error
    finally:
        partial.unlink(missing_ok=True)


def is_same_file(one: Path, other: Path) -> bool:
    """Whether both have the same bytes and nothing waits beside the second one."""
    has_wal = other.with_name(other.name + "-wal").exists()
    return not has_wal and filecmp.cmp(one, other, shallow=False)


def keep(ledger: Path, final: Path) -> None:
    """The ledger as it is now, before another one takes its place. One that SQLite cannot copy is
    kept as its files are, because whoever mends it needs all of them."""
    if damage(ledger) is None:
        copy_whole(ledger, final)
        return
    for side in ("", *SIDE_FILES):
        source = ledger.with_name(ledger.name + side)
        if source.exists():
            partial = final.with_name(final.name + side + ".partial")
            shutil.copyfile(source, partial)
            partial.chmod(0o600)
            take_the_name(partial, final.with_name(final.name + side))


def put_back(backup: Path, ledger: Path) -> None:
    """A copy of the backup takes the place of the ledger. The files beside the old one go first and
    for good: SQLite would write their commits into the ledger that comes."""
    temporary = ledger.with_name(ledger.name + ".restore")
    shutil.copyfile(backup, temporary)
    temporary.chmod(0o600)
    flush(temporary)
    for side in SIDE_FILES:
        ledger.with_name(ledger.name + side).unlink(missing_ok=True)
    flush(ledger.parent)
    take_the_name(temporary, ledger)


def _tables(db: sqlite3.Connection) -> dict[str, list[str]]:
    names = [
        str(row[0])
        for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' "
            "AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name"
        )
    ]
    return {
        name: [str(row[1]) for row in db.execute(f"PRAGMA table_info({_quoted(name)})")]
        for name in names
    }


def _quoted(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _rows(db: sqlite3.Connection, table: str, columns: list[str]) -> Counter[bytes]:
    """Every row as one digest, counted: a changed row is one that is gone and one that is new."""
    named = ", ".join(_quoted(column) for column in columns)
    rows: Counter[bytes] = Counter()
    for row in db.execute(f"SELECT {named} FROM {_quoted(table)}"):
        rows[
            hashlib.blake2b(repr(row).encode("utf-8", "surrogatepass"), digest_size=16).digest()
        ] += 1
    return rows


def _count(number: int, one: str, many: str) -> str:
    return f"{number} {one if number == 1 else many}"


def changes(backup: Path, ledger: Path) -> list[str]:
    """What the ledger has that the backup has not, and the other way round, table by table. Only
    the columns that both have are compared, because a migration adds columns to every row."""
    named: list[str] = []
    with reading(backup) as old, reading(ledger) as new:
        before, after = _tables(old), _tables(new)
        for table in sorted({*before, *after}):
            if table not in after:
                named.append(f"{table}: the table is gone")
                continue
            if table not in before:
                number = int(new.execute(f"SELECT count(*) FROM {_quoted(table)}").fetchone()[0])
                if number:
                    rows = _count(number, "row", "rows")
                    named.append(f"{table}: {rows} in a table that the old version does not know")
                continue
            shared = [column for column in before[table] if column in after[table]]
            first, now = _rows(old, table, shared), _rows(new, table, shared)
            added, gone = (now - first).total(), (first - now).total()
            if added or gone:
                named.append(
                    f"{table}: {_count(added, 'row', 'rows')} of now (new or changed), "
                    f"{_count(gone, 'row', 'rows')} of then (changed or deleted)"
                )
    return named


# What a person calls the rows of these tables. Every other table is the bookkeeping of the program.
_WORDS = {
    "sessions": "conversations",
    "session_entries": "messages",
    "runs": "tasks",
    "memory_notes": "notes of the memory",
    "cron_jobs": "jobs",
    "cron_executions": "runs of jobs",
    "feature_flags": "switches",
    "model_profiles": "what was measured of your models",
    "evolution_candidates": "changes of the harness",
    "pending_approvals": "questions and their answers",
    "paired_devices": "paired devices",
}


def in_words(found: list[str]) -> list[str]:
    """What a person calls the things in the lines of `changes`, each one once."""
    named = {line.split(":")[0] for line in found}
    return [words for table, words in _WORDS.items() if table in named]


def lost_contents(backup: Path, blobs: Path) -> int:
    """How many contents the backup knows that are no longer on the disk: the kernel throws away
    what nothing refers to, and since the upgrade nothing may have referred to these."""
    with reading(backup) as db:
        known = [str(row[0]) for row in db.execute("SELECT sha256 FROM blobs")]
    return sum(1 for digest in known if not (blobs / digest).exists())


def approvals_that_end(ledger: Path) -> tuple[int, int]:
    """Open approvals, and paired devices that act for the owner. Only counted here: the kernel ends
    them itself when it sees a ledger that came back (`approvals.mark` beside the ledger)."""
    with reading(ledger) as db:
        waiting = db.execute(
            "SELECT count(*) FROM pending_approvals"
            " WHERE status IN ('pending', 'approved') AND consumed_at_utc IS NULL"
        ).fetchone()[0]
        devices = db.execute(
            "SELECT count(*) FROM paired_devices WHERE owner_mark IS NOT NULL"
        ).fetchone()[0]
    return int(waiting), int(devices)


def answers_since(backup: Path, ledger: Path) -> list[tuple[str, str]]:
    """What the person has answered since the backup: the answer, and what was asked. A question
    that the kernel has ended by itself, or that a model has reviewed, was answered by nobody."""
    asked = (
        "SELECT approval_id, status, summary FROM pending_approvals"
        " WHERE resolved_by_surface IS NOT NULL"
        " ORDER BY created_at, approval_id"
    )
    with reading(backup) as old, reading(ledger) as new:
        before = {row[0]: row[1] for row in old.execute(asked)}
        words = {"approved": "yes", "denied": "no"}
        return [
            (words.get(status, "yes, not used in its time"), _readable(summary))
            for approval_id, status, summary in new.execute(asked)
            if approval_id not in before
        ]


def _readable(text: object) -> str:
    """One line for a terminal. A model has chosen some of these words, so no sign in them may move
    the cursor or hide the rest."""
    line = "".join(sign if sign.isprintable() else " " for sign in str(text))
    return line if len(line) <= 100 else f"{line[:99]}…"
