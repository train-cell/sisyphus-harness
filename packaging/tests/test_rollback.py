"""Rollback: what it names before the yes, what it gives back, and what it refuses to do twice.

Plan section 16.6, card M8.1, review points 9 to 12. No test here writes an approval: only the
kernel ends one, when it sees a ledger that came back."""

from __future__ import annotations

import json
import shutil
import signal
import sqlite3
import stat
import subprocess
import time
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from installed import (
    LIFECYCLE,
    Archive,
    Life,
    add_session,
    newest,
    old_ledger,
    running_kernel,
    steps_of,
    stopped,
)

NOW = program_schema(ROOT)


@pytest.fixture(scope="module")
def releases(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Archive]:
    base = tmp_path_factory.mktemp("releases")
    return {
        "0.1.0": build_archive(base / "old", "0.1.0", small=True, schema=NOW - 1),
        "0.1.1": build_archive(base / "new", "0.1.1", small=True),
        "same": build_archive(base / "same", "0.0.9", small=True),
    }


@pytest.fixture
def life(tmp_path: Path, releases: dict[str, Archive]) -> Life:
    """0.1.1 runs since a moment, and one session was made with it."""
    life = Life.begin(tmp_path)
    assert life.install(releases["0.1.0"]).code == 0
    old_ledger(life, NOW - 1, "before")
    done = life.upgrade(releases["0.1.1"])
    assert done.code == 0, done.err
    life.works("after")
    return life


def test_the_rollback_names_what_is_lost_and_waits_for_the_yes(life: Life) -> None:
    before = life.files()
    asked = life.rollback()
    assert asked.code == 3
    assert "sessions: 1 row of now" in asked.err and "would be lost" in asked.err
    # A person does not know the names of the tables.
    assert "conversations" in asked.err.split("Table by table:")[0]
    assert "--keep-data" not in asked.err, "0.1.0 cannot read the ledger of now"
    assert life.files() == before


def test_the_rollback_gives_back_the_version_and_its_ledger(life: Life) -> None:
    done = life.rollback("--yes")
    assert done.code == 0, done.err
    assert life.version() == "0.1.0" and life.version("previous") is None
    assert newest(life.ledger) == NOW - 1 and life.sessions() == {"before"}
    [kept] = life.copies("before-rollback")
    assert str(kept) in done.out
    assert life.sessions(kept) == {"before", "after"} and newest(kept) == NOW
    assert stat.S_IMODE(kept.stat().st_mode) == 0o600
    assert stat.S_IMODE(life.ledger.stat().st_mode) == 0o600


def test_what_a_lost_program_left_beside_the_ledger_is_kept_and_not_mixed(life: Life) -> None:
    """A program that is killed leaves its last commits in the file `-wal`. They belong into the
    copy that is kept, and SQLite would write them into the ledger that comes back."""
    ledger = life.ledger
    db = sqlite3.connect(ledger)
    db.execute("PRAGMA wal_autocheckpoint = 0")
    add_session(db, "only in the wal")
    db.commit()
    # The three files as they are while the program lives: closing it would tidy them up.
    files = [ledger.with_name(ledger.name + side) for side in ("", "-wal", "-shm")]
    left = {path: path.read_bytes() for path in files}
    db.close()
    for path, data in left.items():
        path.write_bytes(data)
    assert len(left[files[1]]) > 0
    assert life.rollback("--yes").code == 0
    assert life.sessions() == {"before"} and newest(ledger) == NOW - 1
    [kept] = life.copies("before-rollback")
    assert life.sessions(kept) == {"before", "after", "only in the wal"}


def test_no_kernel_of_the_new_version_can_start_on_the_old_ledger(life: Life) -> None:
    new = life.place / "versions" / "0.1.1"
    assert life.rollback("--yes").code == 0
    assert not new.exists()


def test_a_kernel_that_has_waited_since_before_does_not_get_the_old_ledger(life: Life) -> None:
    """It was started with the new version and asks for the lock of the home for five seconds. With
    the ledger of before in its hands it would migrate it, and the old version could not read it."""
    other, words = life.copy(), ("--yes", "--place")
    steps = steps_of(other, LIFECYCLE, "rollback", *words, other.place)
    removal = next(n for n, step in enumerate(steps) if "_retire" in step)
    program = life.place / "versions" / "0.1.1" / "bin" / "harness-kernel"
    with stopped(life, LIFECYCLE, removal, "rollback", *words, life.place) as held:
        waits = subprocess.Popen(
            [str(program), *life.kernel("--stop-when-stdin-closes")[1:]],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )  # fmt: skip
        try:
            time.sleep(0.5)
            assert waits.poll() is None, "it does not wait for the lock"
            held.send_signal(signal.SIGCONT)
            _out, error = held.communicate(timeout=60)
            assert held.returncode == 0, error
            assert waits.wait(timeout=60) != 0, "it has opened the home"
        finally:
            if waits.poll() is None:
                waits.kill()
                waits.wait()
    assert newest(life.ledger) == NOW - 1 and life.sessions() == {"before"}


def test_a_second_rollback_is_refused_and_takes_nothing(life: Life) -> None:
    assert life.rollback("--yes").code == 0
    life.works("since the rollback")
    before = life.files()
    second = life.rollback("--yes")
    assert second.code == 2 and "ERR_ROLLED_BACK" in second.err
    assert life.files() == before


def test_an_upgrade_after_a_rollback_begins_anew(life: Life, releases: dict[str, Archive]) -> None:
    assert life.rollback("--yes").code == 0
    life.works("since the rollback")
    done = life.upgrade(releases["0.1.1"])
    assert done.code == 0, done.err
    assert life.sessions() == {"before", "since the rollback"}
    assert life.rollback("--yes").code == 0
    assert life.sessions() == {"before", "since the rollback"}


def test_a_changed_row_is_not_hidden_by_equal_counts(life: Life) -> None:
    with sqlite3.connect(life.ledger) as db:
        db.execute("DELETE FROM sessions WHERE session_id = 'after'")
        db.execute("UPDATE sessions SET status = 'archived' WHERE session_id = 'before'")
    db.close()
    asked = life.rollback()
    assert asked.code == 3
    assert "sessions: 1 row of now (new or changed), 1 row of then" in asked.err


def test_contents_that_were_thrown_away_since_are_counted(life: Life) -> None:
    """The backup knows a content whose file the kernel has removed since the upgrade."""
    receipt = json.loads((life.place / "state" / "receipt.json").read_text(encoding="utf-8"))
    with sqlite3.connect(receipt["backup"]) as db:
        row = ("a" * 64, 1, "keep", "2026-12-01T00:00:00Z")
        columns = "sha256, bytes, retention_class, created_at"
        db.execute(f"INSERT INTO blobs ({columns}) VALUES (?, ?, ?, ?)", row)
    db.close()
    asked = life.rollback()
    assert asked.code == 3 and "1 contents of then were thrown away" in asked.err


def test_the_owner_mark_is_named_and_kept(life: Life) -> None:
    mark = life.ledger.parent / "approvals.mark"
    assert mark.is_file()
    before = mark.read_bytes()
    assert "owner's approval mark is kept" in life.rollback().err
    assert life.rollback("--yes").code == 0
    assert mark.read_bytes() == before


def test_a_running_kernel_stops_the_rollback(life: Life) -> None:
    with running_kernel(life):
        done = life.rollback("--yes")
        assert done.code == 2 and "ERR_KERNEL_RUNNING" in done.err
        assert life.version() == "0.1.1" and life.copies("before-rollback") == []


def test_a_backup_that_is_gone_or_damaged_changes_nothing(life: Life) -> None:
    [backup] = life.copies("backup")
    good = backup.read_bytes()
    for bad in (None, good[: len(good) // 2]):
        backup.unlink()
        if bad is not None:
            backup.write_bytes(bad)
        done = life.rollback("--yes")
        assert done.code == 2 and "ERR_NO_BACKUP" in done.err, done.err
        assert life.version() == "0.1.1" and life.sessions() == {"before", "after"}
        backup.write_bytes(good)
    assert life.rollback("--yes").code == 0


def test_a_damaged_ledger_of_now_can_still_go_back(life: Life) -> None:
    with life.ledger.open("r+b") as handle:
        handle.seek(4096)
        handle.write(b"\x00" * 4096 * 8)
    damaged = life.ledger.read_bytes()
    assert "nobody can say what is lost" in life.rollback().err
    done = life.rollback("--yes")
    assert done.code == 0, done.err
    assert life.sessions() == {"before"}
    assert [path.read_bytes() for path in life.copies("before-rollback")] == [damaged]


def test_another_home_than_the_one_of_the_upgrade_is_refused(life: Life, tmp_path: Path) -> None:
    other = Life(life.person, life.place, tmp_path / "other home", life.temporary)
    old_ledger(other, NOW - 1, "of somebody else")
    done = life.rollback("--app-home", other.app_home, "--yes")
    assert done.code == 2 and "ERR_NO_HOME" in done.err
    assert other.sessions() == {"of somebody else"} and life.version() == "0.1.1"


def test_the_data_can_stay_when_the_old_version_reads_it(
    tmp_path: Path, releases: dict[str, Archive]
) -> None:
    life = Life.begin(tmp_path)
    assert life.install(releases["same"]).code == 0
    life.open_home()
    assert life.upgrade(releases["0.1.1"]).code == 0
    life.works("after")
    assert "--keep-data" in life.rollback().err
    done = life.rollback("--keep-data", "--yes")
    assert done.code == 0, done.err
    assert life.version() == "0.0.9" and life.sessions() == {"after"}
    assert life.copies("before-rollback") == []


def test_the_data_cannot_stay_when_the_old_version_does_not_read_it(life: Life) -> None:
    before = life.ledger.read_bytes()
    done = life.rollback("--keep-data", "--yes")
    assert done.code == 2 and "ERR_NEWER_LEDGER" in done.err
    assert "0.1.0 cannot read the ledger as it is now: go back without --keep-data" in done.err
    assert life.version() == "0.1.1" and life.sessions() == {"before", "after"}
    assert life.ledger.read_bytes() == before


def test_an_old_version_that_is_gone_is_said(life: Life) -> None:
    shutil.rmtree(life.place / "versions" / "0.1.0")
    done = life.rollback("--yes")
    assert done.code == 2 and "ERR_NO_PREVIOUS" in done.err
    assert life.sessions() == {"before", "after"}


def test_work_after_a_rollback_that_was_cut_off_is_not_replaced(life: Life) -> None:
    """Killed after the old version had its link back: the person works, and runs rollback again."""
    copy = life.copy()
    steps = steps_of(copy, LIFECYCLE, "rollback", "--place", copy.place, "--yes")
    switch = next(n for n, step in enumerate(steps) if "place.point: temporary.replace" in step)
    life.rollback("--yes", cut=("kill", switch + 1))
    assert life.version() == "0.1.0" and life.sessions() == {"before"}
    life.works("since then")
    done = life.rollback("--yes")
    assert done.code == 0, done.err
    assert life.sessions() == {"before", "since then"}
    assert not (life.place / "state" / "journal.json").exists()
    assert not (life.place / "versions" / "0.1.1").exists()
