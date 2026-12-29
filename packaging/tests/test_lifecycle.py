"""Upgrade: what it refuses before the first change, and what it leaves. Real commands and kernels.

Plan section 16.6, Appendix A "Migration contract", card M8.1, review points 9 to 13. The kills are
in `test_cut_off.py`, the way back is in `test_rollback.py`."""

from __future__ import annotations

import json
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from home import kernel_running
from installed import LIFECYCLE, Archive, Life, newest, old_ledger, running_kernel

NOW = program_schema(ROOT)
SCHEMA = ROOT / "crates" / "harness-ledger" / "schema"


@pytest.fixture(scope="module")
def releases(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Archive]:
    """0.1.0 is a program of the schema before this one, 0.1.1 is the program of today."""
    base = tmp_path_factory.mktemp("releases")
    return {
        "0.1.0": build_archive(base / "old", "0.1.0", small=True, schema=NOW - 1),
        "0.1.1": build_archive(base / "new", "0.1.1", small=True),
        "0.1.2": build_archive(base / "next", "0.1.2", small=True),
    }


@pytest.fixture
def life(tmp_path: Path, releases: dict[str, Archive]) -> Life:
    """0.1.0 is installed, and its ledger has one session."""
    life = Life.begin(tmp_path)
    assert life.install(releases["0.1.0"]).code == 0
    old_ledger(life, NOW - 1, "before")
    return life


def refused(life: Life, archive: Archive, code: str, *words: object) -> str:
    """The upgrade says `code` and changes nothing: no byte, no folder, no name."""
    before = life.files()
    done = life.upgrade(archive, *words)
    assert done.code == 2 and code in done.err, done.err
    after = life.files()
    # The lock files are made by whoever looks first, and hold nothing.
    for lock in ("run", "run/kernel.lock"):
        after.pop(str(life.app_home / lock), None)
        before.pop(str(life.app_home / lock), None)
    assert after == before
    return done.err


def test_a_good_upgrade_switches_migrates_and_keeps_a_backup(
    life: Life, releases: dict[str, Archive]
) -> None:
    done = life.upgrade(releases["0.1.1"])
    assert done.code == 0, done.err
    assert (life.version(), life.version("previous")) == ("0.1.1", "0.1.0")
    assert newest(life.ledger) == NOW and life.sessions() == {"before"}
    [backup] = life.copies()
    assert str(backup) in done.out
    assert newest(backup) == NOW - 1 and life.sessions(backup) == {"before"}
    assert stat.S_IMODE(backup.stat().st_mode) == 0o600
    receipt = json.loads((life.place / "state" / "receipt.json").read_text(encoding="utf-8"))
    assert (receipt["version"], receipt["previous"]) == ("0.1.1", "0.1.0")
    assert not (life.place / "state" / "journal.json").exists()
    life.open_home()


def test_no_copy_of_the_ledger_stays_outside_of_the_home(
    life: Life, releases: dict[str, Archive]
) -> None:
    assert life.upgrade(releases["0.1.1"]).code == 0
    assert list(life.temporary.iterdir()) == []


def test_an_upgrade_before_the_first_start_needs_no_ledger(
    tmp_path: Path, releases: dict[str, Archive]
) -> None:
    life = Life.begin(tmp_path)
    assert life.install(releases["0.1.0"]).code == 0
    done = life.upgrade(releases["0.1.1"])
    assert done.code == 0 and "no backup" in done.out, done.err
    assert life.version() == "0.1.1" and not life.app_home.exists()
    life.open_home()


def test_two_upgrades_one_after_the_other(life: Life, releases: dict[str, Archive]) -> None:
    assert life.upgrade(releases["0.1.1"]).code == 0
    assert life.upgrade(releases["0.1.2"]).code == 0
    assert (life.version(), life.version("previous")) == ("0.1.2", "0.1.1")
    assert life.rollback("--yes").code == 0
    assert (life.version(), life.version("previous")) == ("0.1.1", None)
    assert life.sessions() == {"before"}


# --- refusals before the first change -------------------------------------------------------------


def test_a_newer_ledger_is_refused(life: Life, releases: dict[str, Archive]) -> None:
    with sqlite3.connect(life.ledger) as db:
        row = (999, "from a newer program", "0" * 64, "2026-12-26T00:00:00Z")
        db.execute("INSERT INTO schema_migrations VALUES (?, ?, ?, ?)", row)
    db.close()
    refused(life, releases["0.1.1"], "ERR_NEWER_LEDGER")


def test_a_build_of_another_branch_never_gets_the_ledger(life: Life, tmp_path: Path) -> None:
    """The numbers of the migrations have gaps, because the branches of one plan are joined one by
    one. A build that knows 22 is before the ledger with 24, and it says so before it changes
    anything, whatever its own version is called."""
    before_it = build_archive(tmp_path / "branch", "0.1.1", small=True, schema=22)
    said = refused(life, before_it, "ERR_NEWER_LEDGER")
    assert f"the ledger has migration {NOW - 1}, this program knows up to 22" in said


def test_a_ledger_with_a_migration_that_this_build_passed_over_is_refused(
    life: Life, releases: dict[str, Archive]
) -> None:
    """The other way around: the ledger has a 22 of another branch, and this build goes from 20 to
    23. The newest number alone looks right, so the trial on the copy has to notice it."""
    numbers = {int(path.name[:4]) for path in SCHEMA.glob("*.sql")}
    # 22 today. When the branches are joined and no gap is left, 0 is one that nobody knows.
    missing = max(number for number in range(NOW) if number not in numbers)
    with sqlite3.connect(life.ledger) as db:
        row = (missing, "of another branch", "0" * 64, "2026-12-26T00:00:00Z")
        db.execute("INSERT INTO schema_migrations VALUES (?, ?, ?, ?)", row)
    db.close()
    refused(life, releases["0.1.1"], "ERR_TRIAL")


def test_a_damaged_ledger_is_refused(life: Life, releases: dict[str, Archive]) -> None:
    with life.ledger.open("r+b") as handle:
        handle.seek(4096 * 3)
        handle.write(b"\x00" * 4096 * 4)
    refused(life, releases["0.1.1"], "ERR_LEDGER")


def test_a_ledger_that_is_gone_is_not_replaced_by_an_empty_one(
    life: Life, releases: dict[str, Archive]
) -> None:
    life.ledger.unlink()
    refused(life, releases["0.1.1"], "ERR_LEDGER")


def test_the_same_and_an_older_version_are_refused(
    life: Life, releases: dict[str, Archive]
) -> None:
    refused(life, releases["0.1.0"], "ERR_ALREADY")
    assert life.upgrade(releases["0.1.2"]).code == 0
    refused(life, releases["0.1.1"], "ERR_OLDER")


def test_a_home_that_is_named_wrongly_is_refused(
    life: Life, releases: dict[str, Archive], tmp_path: Path
) -> None:
    for wrong in (tmp_path / "not there", life.person):
        refused(life, releases["0.1.1"], "ERR_NO_HOME", "--app-home", wrong)
    assert life.upgrade(releases["0.1.1"], "--app-home", life.app_home).code == 0


def test_a_running_kernel_stops_the_upgrade(life: Life, releases: dict[str, Archive]) -> None:
    shutil.rmtree(life.app_home)
    life.open_home()
    with running_kernel(life):
        done = life.upgrade(releases["0.1.1"])
        assert done.code == 2 and "ERR_KERNEL_RUNNING" in done.err
        assert life.version() == "0.1.0" and life.copies() == []
        assert not (life.place / "state" / "journal.json").exists()


def test_the_refusal_says_how_to_end_the_kernel_and_that_works(
    life: Life, releases: dict[str, Archive]
) -> None:
    """After the last command of a person the kernel stays for half an hour, and no program is left
    that they could end. The line that the refusal gives ends that one kernel, and no other one."""
    shutil.rmtree(life.app_home)
    life.open_home()
    other = Life(life.person, life.place, life.app_home.with_name("ένα άλλο"), life.temporary)
    with running_kernel(other), running_kernel(life):
        said = life.upgrade(releases["0.1.1"]).err
        assert "30 minutes" in said and "`daemon stop`" in said
        [line] = [line for line in said.splitlines() if line.startswith("  kill ")]
        subprocess.run(["/bin/sh", "-c", line], check=True)
        until = time.monotonic() + 30
        while kernel_running(life.app_home) and time.monotonic() < until:
            time.sleep(0.05)
        assert not kernel_running(life.app_home) and kernel_running(other.app_home)
        done = life.upgrade(releases["0.1.1"])
        assert done.code == 0, done.err


def test_too_little_room_for_the_copies_is_said_before_the_first_one(
    life: Life, releases: dict[str, Archive]
) -> None:
    # A ledger with a hole of the size of the disk: the file system gives it no block, and a copy of
    # it would need all of them.
    free = shutil.disk_usage(life.app_home).free
    with life.ledger.open("r+b") as handle:
        handle.truncate(free // 4096 * 4096)
    before = life.ledger.stat().st_blocks
    done = life.upgrade(releases["0.1.1"])
    assert done.code == 2 and ("ERR_NO_SPACE" in done.err or "ERR_LEDGER" in done.err), done.err
    assert life.ledger.stat().st_blocks == before
    assert life.version() == "0.1.0" and life.copies() == []


# --- failures in the middle -----------------------------------------------------------------------


def one_kilobyte_a_file() -> None:
    import resource

    resource.setrlimit(resource.RLIMIT_FSIZE, (1024, 1024))
    signal.signal(signal.SIGXFSZ, signal.SIG_IGN)


def test_a_full_disk_changes_nothing(life: Life, releases: dict[str, Archive]) -> None:
    # stands in: a full disk. This computer cannot fill one without rights, so each file that the
    # upgrade writes ends at one kilobyte.
    before = life.files()
    archive, sums = releases["0.1.1"]
    words = ("upgrade", "--place", life.place, "--archive", archive, "--sums", sums)
    done = subprocess.run(
        [sys.executable, str(LIFECYCLE), *map(str, words)],
        capture_output=True,
        text=True,
        env=life.environment,
        preexec_fn=one_kilobyte_a_file,
        check=False,
    )
    assert done.returncode == 2 and "Traceback" not in done.stderr, done.stderr
    after = life.files()
    for lock in ("run", "run/kernel.lock"):
        after.pop(str(life.app_home / lock), None)
    assert after == before
    assert life.upgrade(releases["0.1.1"]).code == 0


def spoil_a_migration(life: Life) -> None:
    """The ledger says that another program made one of its tables, so the kernel of today refuses
    to open it (`check_applied` in migrate.rs)."""
    with sqlite3.connect(life.ledger) as db:
        db.execute("UPDATE schema_migrations SET sha256 = ? WHERE version = 3", ("0" * 64,))
    db.close()


def test_a_ledger_that_the_new_version_does_not_open_stops_at_the_copy(
    life: Life, releases: dict[str, Archive]
) -> None:
    spoil_a_migration(life)
    error = refused(life, releases["0.1.1"], "ERR_TRIAL")
    assert "nothing was changed" in error
    assert list(life.temporary.iterdir()) == []


def test_a_migration_that_fails_on_the_real_ledger_gives_back_the_old_version(
    life: Life, releases: dict[str, Archive]
) -> None:
    """The trial was good, and then the disk lets nobody write into the folder of the ledger."""
    steps = steps_before_the_migration(life, releases["0.1.1"])
    archive, sums = releases["0.1.1"]
    words = ("upgrade", "--place", life.place, "--archive", archive, "--sums", sums)
    life.run(LIFECYCLE, *words, cut=("kill", steps))
    assert life.version() == "0.1.1", "the kill is not after the switch"
    spoil_a_migration(life)
    done = life.upgrade(releases["0.1.1"], "--resume")
    assert done.code == 2 and "ERR_MIGRATION" in done.err and "0.1.0 runs again" in done.err
    assert life.version() == "0.1.0" and life.version("previous") is None
    assert not (life.place / "versions" / "0.1.1").exists()
    # The old version reads the ledger as it is, so nothing was replaced and no copy stays.
    assert newest(life.ledger) == NOW - 1 and life.sessions() == {"before"}
    assert life.copies() == []
    assert not (life.place / "state" / "journal.json").exists()


def test_a_ledger_that_the_old_version_cannot_read_comes_back_from_the_backup(
    life: Life, releases: dict[str, Archive]
) -> None:
    """The new kernel has migrated the ledger, and then it does not open it any more."""
    steps = steps_before_the_migration(life, releases["0.1.1"])
    archive, sums = releases["0.1.1"]
    words = ("upgrade", "--place", life.place, "--archive", archive, "--sums", sums)
    life.run(LIFECYCLE, *words, cut=("kill", steps))
    life.open_home()
    life.works("after the switch")
    assert newest(life.ledger) == NOW
    spoil_a_migration(life)
    done = life.upgrade(releases["0.1.1"], "--resume")
    assert done.code == 2 and "ERR_MIGRATION" in done.err and "0.1.0 runs again" in done.err
    assert life.version() == "0.1.0" and not (life.place / "versions" / "0.1.1").exists()
    assert newest(life.ledger) == NOW - 1 and life.sessions() == {"before"}
    # What was done with the new version is kept, and the person hears where, and what ends with it.
    [kept] = life.copies("before-rollback")
    assert life.sessions(kept) == {"before", "after the switch"} and str(kept) in done.err
    assert "all open approvals end" in done.err and "no paired device acts for you" in done.err


def steps_before_the_migration(life: Life, archive: Archive) -> int:
    """The number of the first step after the switch, from a whole run on a copy of this life."""
    from installed import steps_of

    copy = life.copy()
    words = ("upgrade", "--place", copy.place, "--archive", archive[0], "--sums", archive[1])
    steps = steps_of(copy, LIFECYCLE, *words)
    switch = max(n for n, step in enumerate(steps) if "place.point: temporary.replace" in step)
    return switch + 1


# --- the journal ----------------------------------------------------------------------------------


def test_resume_without_an_unfinished_upgrade_is_refused(
    life: Life, releases: dict[str, Archive]
) -> None:
    refused(life, releases["0.1.1"], "ERR_JOURNAL", "--resume")


@pytest.mark.parametrize(
    "change",
    [
        lambda data: data | {"trial": "/Users"},
        lambda data: data | {"backup": "/etc/hosts"},
        lambda data: data | {"kept": ["../../notes.sqlite"]},
        lambda data: data | {"new": "../../.."},
        lambda data: data | {"previous": "/"},
        lambda data: data | {"more": True},
        lambda _data: {},
    ],
    ids=["trial", "backup", "kept", "new", "previous", "a word more", "empty"],
)
def test_a_journal_that_names_other_files_is_refused(
    life: Life, releases: dict[str, Archive], change: Callable[[dict[str, object]], object]
) -> None:
    state = life.ledger.parent
    data: dict[str, object] = {
        "kind": "upgrade",
        "old": "0.1.0",
        "new": "0.1.1",
        "app_home": str(life.app_home),
        "backup": str(state / "ledger-backup-0.1.0-x.sqlite"),
        "trial": str(life.temporary / "sisy-try-00000000"),
    }
    journal = life.place / "state" / "journal.json"
    journal.write_text(json.dumps(change(data)), encoding="utf-8")
    refused(life, releases["0.1.1"], "ERR_RECORD", "--resume")
    assert "ERR_RECORD" in life.rollback("--yes").err
