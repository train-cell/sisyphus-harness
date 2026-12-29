"""The journal of an upgrade or a rollback: what it is about to make, written down before it is made
(plan section 16.6, Appendix A "Recovery protocol").

Every copy of the data of the person that a cut off work can leave is named here first, so the next
run finds it, wherever it lies.
"""

from __future__ import annotations

import re
import shutil
from dataclasses import asdict, dataclass, field
from pathlib import Path

from contents import VERSION, Refused
from durable import read_json, remove, write_json
from place import JOURNAL

UPGRADE, ROLLBACK = "upgrade", "rollback"
TRIAL = re.compile(r"sisy-try-[0-9a-f]{8}")
COPY = re.compile(r"ledger-(?:backup|before-rollback)-[A-Za-z0-9.-]+\.sqlite")


@dataclass
class Journal:
    kind: str
    old: str
    new: str
    app_home: str
    archive_sha256: str = ""
    # The link `previous` as it was, to put it back.
    previous: str | None = None
    # The copy of the ledger that a rollback gives back, and the folder of the trial.
    backup: str | None = None
    trial: str | None = None
    # The ledgers that were replaced, each kept under its own name.
    kept: list[str] = field(default_factory=list)
    keeps_data: bool = False


def _is_right(journal: Journal) -> bool:
    copies = [Path(name) for name in ([journal.backup] if journal.backup else []) + journal.kept]
    state = Path(journal.app_home) / "state"
    return (
        journal.kind in (UPGRADE, ROLLBACK)
        and all(VERSION.fullmatch(version) for version in (journal.old, journal.new))
        and (journal.previous is None or VERSION.fullmatch(journal.previous) is not None)
        and Path(journal.app_home).is_absolute()
        and (journal.trial is None or TRIAL.fullmatch(Path(journal.trial).name) is not None)
        and all(copy.parent == state and COPY.fullmatch(copy.name) for copy in copies)
    )


def read_journal(place: Path) -> Journal | None:
    """The work that is unfinished here, or None. What it names is removed later, so a journal that
    names anything else than a copy of ours is refused."""
    path = place / JOURNAL
    if not path.exists():
        return None
    data = read_json(path)
    try:
        return checked(Journal(**data), path)
    except TypeError as error:
        raise _not_ours(path) from error


def checked(journal: Journal, path: Path) -> Journal:
    if not _is_right(journal):
        raise _not_ours(path)
    return journal


def _not_ours(path: Path) -> Refused:
    return Refused("ERR_RECORD", f"{path} does not hold what this program writes there")


def write_journal(place: Path, journal: Journal) -> None:
    write_json(place / JOURNAL, asdict(journal))


def end_journal(place: Path) -> None:
    remove(place / JOURNAL)


def clear_left(journal: Journal) -> None:
    """What a cut off work has left half made: the folder of the trial, which holds a copy of the
    ledger and lies outside of the home, and copies that did not get their name."""
    if journal.trial is not None:
        shutil.rmtree(journal.trial, ignore_errors=True)
    state = Path(journal.app_home) / "state"
    for copy in ([journal.backup] if journal.backup else []) + journal.kept:
        for partial in state.glob(f"{Path(copy).name}*.partial"):
            partial.unlink()
    (state / "ledger.sqlite.restore").unlink(missing_ok=True)
