"""Rollback: what it names before the yes, what it gives back, and what it refuses to do twice.

Plan section 16.6, card M8.1, review points 9 to 12. The approval table is not written here: the
owner's approval mark is shown as a count, and the approvals stay as the kernel left them.
"""

from __future__ import annotations

import sqlite3
import stat
from pathlib import Path

import pytest
from conftest_archive import build_archive
from test_lifecycle import LIFECYCLE, install_old, ledger_of, run, target, upgrade_args


@pytest.fixture(scope="module")
def releases(tmp_path_factory: pytest.TempPathFactory) -> dict[str, tuple[Path, Path]]:
    base = tmp_path_factory.mktemp("rollback-releases")
    old = base / "old"
    new = base / "new"
    old.mkdir()
    new.mkdir()
    return {"0.1.0": build_archive(old, "0.1.0"), "0.1.1": build_archive(new, "0.1.1")}


def rollback_args(place: Path, app_home: Path, *, yes: bool) -> list[str]:
    args = ["rollback", "--place", str(place), "--app-home", str(app_home)]
    return [*args, "--yes"] if yes else args


def test_the_rollback_names_the_owner_mark_before_the_yes(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    assert (app_home / "state" / "approvals.mark").is_file()
    assert run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path).returncode == 0
    asked = run(LIFECYCLE, rollback_args(place, app_home, yes=False), tmp_path)
    assert asked.returncode == 3, asked.stderr
    assert "owner's approval mark" in asked.stderr
    assert "the mark file is kept" in asked.stderr
    assert target(place, "current") == "0.1.1"


def test_previous_leads_back_and_a_second_rollback_is_refused(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    assert run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path).returncode == 0
    first = run(LIFECYCLE, rollback_args(place, app_home, yes=True), tmp_path)
    assert first.returncode == 0, first.stderr
    assert target(place, "current") == "0.1.0"
    assert target(place, "previous") == "0.1.1"
    with sqlite3.connect(ledger_of(app_home)) as db:
        db.execute(
            "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at,"
            " updated_at) VALUES ('s-after', 'tui', 'ask', 'test', 'idle',"
            " '2026-12-26T02:00:00Z', '2026-12-26T02:00:00Z')"
        )
    second = run(LIFECYCLE, rollback_args(place, app_home, yes=True), tmp_path)
    assert second.returncode == 2 and "ERR_ROLLED_BACK" in second.stderr
    with sqlite3.connect(ledger_of(app_home)) as db:
        kept = db.execute("SELECT count(*) FROM sessions WHERE session_id = 's-after'").fetchone()
    assert kept == (1,)


def test_a_changed_row_is_named_and_not_hidden_by_equal_counts(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    with sqlite3.connect(ledger_of(app_home)) as db:
        db.execute(
            "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at,"
            " updated_at) VALUES ('s-old', 'tui', 'ask', 'test', 'idle',"
            " '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')"
        )
    assert run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path).returncode == 0
    with sqlite3.connect(ledger_of(app_home)) as db:
        db.execute("UPDATE sessions SET status = 'archived' WHERE session_id = 's-old'")
    asked = run(LIFECYCLE, rollback_args(place, app_home, yes=False), tmp_path)
    assert asked.returncode == 3, asked.stderr
    assert "sessions" in asked.stderr
    assert "nothing since the upgrade" not in asked.stderr


def test_the_kept_ledger_is_owner_only(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    assert run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path).returncode == 0
    assert run(LIFECYCLE, rollback_args(place, app_home, yes=True), tmp_path).returncode == 0
    kept = list((app_home / "state").glob("ledger-before-rollback-*.sqlite"))
    assert len(kept) == 1
    assert stat.S_IMODE(kept[0].stat().st_mode) == 0o600
