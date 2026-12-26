"""Upgrade, rollback and their kills: real kernels, real processes, real SIGKILL.

Plan section 16.6, Appendix A "Migration contract", card M8.1, order points 5 and 6."""

from __future__ import annotations

import json
import os
import signal
import sqlite3
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest_archive import DEBUG_KERNEL, build_archive

from conftest import PACKAGING, ROOT, short_home

LIFECYCLE = PACKAGING / "lifecycle.py"
HOLD = PACKAGING / "tests" / "hold_upgrade.py"
INSTALLER = PACKAGING / "installer.py"
STEPS = ["backup", "staged", "trial", "switched", "migrated"]
GREEK = "εγκατάσταση ελληνικά"


@pytest.fixture(scope="module")
def releases(tmp_path_factory: pytest.TempPathFactory) -> dict[str, tuple[Path, Path]]:
    base = tmp_path_factory.mktemp("releases")
    old = base / "old"
    new = base / "new"
    old.mkdir()
    new.mkdir()
    return {"0.1.0": build_archive(old, "0.1.0"), "0.1.1": build_archive(new, "0.1.1")}


def env_of(home: Path) -> dict[str, str]:
    return {
        "HOME": str(home),
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "LANG": "en_US.UTF-8",
    }


def passphrase(folder: Path) -> Path:
    path = folder / "passphrase.txt"
    path.write_text("a passphrase made for this test only\n", encoding="utf-8")
    return path


def run(script: Path, args: list[str], home: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(script), *args],
        capture_output=True,
        text=True,
        env=env_of(home),
        check=False,
        cwd=ROOT / "packaging",
    )


def kernel_start_once(kernel: Path, app_home: Path, secret: Path) -> None:
    """Starts a real kernel on the home: it migrates the ledger, then stops with nobody asking."""
    done = subprocess.run(
        [
            str(kernel),
            "--app-home",
            str(app_home),
            "--idle-exit",
            "1",
            "--secret-store",
            "vault",
            "--vault-passphrase-file",
            str(secret),
        ],
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert done.returncode == 0, done.stderr


def install_old(tmp_path: Path, releases: dict[str, tuple[Path, Path]]) -> tuple[Path, Path]:
    """An installation of 0.1.0 in a spaced Greek folder, and a home with a ledger."""
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / GREEK / "place with space"
    archive, sums = releases["0.1.0"]
    done = run(
        INSTALLER,
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
    )
    assert done.returncode == 0, done.stderr
    app_home = short_home() / "d ελληνικά"
    kernel_start_once(DEBUG_KERNEL, app_home, passphrase(tmp_path))
    return place, app_home


def upgrade_args(place: Path, app_home: Path, releases: dict[str, tuple[Path, Path]]) -> list[str]:
    archive, sums = releases["0.1.1"]
    return [
        "upgrade",
        "--place",
        str(place),
        "--archive",
        str(archive),
        "--sums",
        str(sums),
        "--app-home",
        str(app_home),
        "--secret-store",
        "vault",
        "--vault-passphrase-file",
        str(passphrase(place.parent)),
    ]


def snapshot(folder: Path) -> dict[str, str]:
    found: dict[str, str] = {}
    for path in sorted(folder.rglob("*")):
        key = str(path.relative_to(folder))
        if path.is_symlink():
            found[key] = "link:" + str(path.readlink())
        elif path.is_file():
            found[key] = f"file:{path.stat().st_size}"
        else:
            found[key] = "dir"
    return found


def ledger_of(app_home: Path) -> Path:
    return app_home / "state" / "ledger.sqlite"


def integrity(path: Path) -> str:
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        return str(db.execute("PRAGMA integrity_check").fetchone()[0])


def schema_max(path: Path) -> int:
    with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
        return int(db.execute("SELECT max(version) FROM schema_migrations").fetchone()[0])


def target(place: Path, name: str) -> str:
    return (place / name).resolve().name


def test_a_good_upgrade_switches_the_version_and_keeps_a_backup(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    done = run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path / "home")
    assert done.returncode == 0, done.stderr
    assert target(place, "current") == "0.1.1"
    assert target(place, "previous") == "0.1.0"
    backups = sorted((app_home / "state").glob("ledger-backup-0.1.0-*.sqlite"))
    assert len(backups) == 1
    assert integrity(backups[0]) == "ok"
    assert integrity(ledger_of(app_home)) == "ok"
    assert schema_max(ledger_of(app_home)) == schema_max(backups[0])
    assert not (place / "state" / "journal.json").exists()
    receipt = json.loads((place / "state" / "receipt.json").read_text(encoding="utf-8"))
    assert receipt["version"] == "0.1.1"


def test_a_newer_ledger_is_refused_before_anything_changes(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    with sqlite3.connect(ledger_of(app_home)) as db:
        db.execute(
            "INSERT INTO schema_migrations (version, name, sha256, applied_utc) "
            "VALUES (999, 'from a newer program', ?, '2026-12-26T00:00:00Z')",
            ("0" * 64,),
        )
    before_place = snapshot(place)
    before_home = snapshot(app_home)
    done = run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path / "home")
    assert done.returncode == 2
    assert "ERR_NEWER_LEDGER" in done.stderr
    assert snapshot(place) == before_place
    assert snapshot(app_home) == before_home


@pytest.mark.parametrize("step", STEPS)
def test_a_kill_at_each_step_leaves_a_complete_version(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]], step: str
) -> None:
    place, app_home = install_old(tmp_path, releases)
    args = upgrade_args(place, app_home, releases)
    held = subprocess.Popen(
        [sys.executable, str(HOLD), step, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env_of(tmp_path / "home"),
        cwd=ROOT / "packaging",
    )
    try:
        assert held.stdout is not None
        assert held.stdout.readline().strip() == f"held at {step}"
        held.send_signal(signal.SIGKILL)
    finally:
        held.wait(timeout=60)
    assert held.returncode == -signal.SIGKILL
    current = target(place, "current")
    assert current in {"0.1.0", "0.1.1"}
    assert (place / "versions" / current / "bin" / "harness-kernel").is_file()
    assert integrity(ledger_of(app_home)) == "ok"
    for backup in (app_home / "state").glob("ledger-backup-*.sqlite"):
        assert integrity(backup) == "ok"
    resumed = run(
        LIFECYCLE, [*upgrade_args(place, app_home, releases), "--resume"], tmp_path / "home"
    )
    assert resumed.returncode == 0, resumed.stderr
    assert target(place, "current") == "0.1.1"
    assert not (place / "state" / "journal.json").exists()
    new_facts = json.loads(
        (place / "versions" / "0.1.1" / "release.json").read_text(encoding="utf-8")
    )
    assert schema_max(ledger_of(app_home)) == new_facts["program_schema"]


def test_a_full_disk_stands_in_as_a_size_limit_and_nothing_is_switched(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    # stands in: a full disk. This computer cannot fill a disk without rights, so the write
    # of the upgrade gets a size limit of one kilobyte, which the kernel's own limit does not reach.
    place, app_home = install_old(tmp_path, releases)
    before_home = snapshot(app_home)

    def small_files() -> None:
        import resource

        resource.setrlimit(resource.RLIMIT_FSIZE, (1024, 1024))
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)

    done = subprocess.run(
        [sys.executable, str(LIFECYCLE), *upgrade_args(place, app_home, releases)],
        capture_output=True,
        text=True,
        env=env_of(tmp_path / "home"),
        cwd=ROOT / "packaging",
        preexec_fn=small_files,
        check=False,
    )
    assert done.returncode != 0
    assert target(place, "current") == "0.1.0"
    assert snapshot(app_home) == before_home
    assert not (place / "versions" / "0.1.1").exists()


def settle(log: Path) -> None:
    """The kernel writes its start-up lines after its socket appears: wait for a quiet log."""
    last, quiet = -1, 0
    for _ in range(200):
        size = log.stat().st_size if log.exists() else 0
        quiet = quiet + 1 if size == last else 0
        last = size
        if quiet >= 5:
            return
        time.sleep(0.05)


def test_a_running_kernel_stops_the_upgrade_before_anything_changes(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    before_place = snapshot(place)
    kernel = subprocess.Popen(
        [
            str(DEBUG_KERNEL),
            "--app-home",
            str(app_home),
            "--secret-store",
            "vault",
            "--vault-passphrase-file",
            str(passphrase(tmp_path)),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        socket = app_home / "run" / "kernel.sock"
        while not socket.exists() and kernel.poll() is None:
            time.sleep(0.05)
        settle(app_home / "logs" / "kernel.log")
        # The kernel's own start-up (its socket, its log, its migrated ledger) is the state that the
        # refused upgrade must leave alone: the snapshot is taken after it.
        before_home = snapshot(app_home)
        done = run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path / "home")
        assert done.returncode == 2
        assert "ERR_KERNEL_RUNNING" in done.stderr
        assert snapshot(place) == before_place
        assert snapshot(app_home) == before_home
    finally:
        kernel.send_signal(signal.SIGTERM)
        kernel.wait(timeout=60)


def test_rollback_names_what_changed_and_gives_back_the_old_version(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    assert (
        run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path / "home").returncode == 0
    )
    with sqlite3.connect(ledger_of(app_home)) as db:
        db.execute(
            "INSERT INTO sessions (session_id, surface, mode, model_profile, status, created_at, "
            "updated_at) VALUES ('after-upgrade', 'tui', 'ask', 'profile', 'idle', "
            "'2026-12-26T01:00:00Z', '2026-12-26T01:00:00Z')"
        )
    before = snapshot(place)
    asked = run(
        LIFECYCLE,
        ["rollback", "--place", str(place), "--app-home", str(app_home)],
        tmp_path / "home",
    )
    assert asked.returncode == 3
    assert "sessions" in asked.stderr
    assert snapshot(place) == before
    done = run(
        LIFECYCLE,
        ["rollback", "--place", str(place), "--app-home", str(app_home), "--yes"],
        tmp_path / "home",
    )
    assert done.returncode == 0, done.stderr
    assert target(place, "current") == "0.1.0"
    kept = sorted((app_home / "state").glob("ledger-before-rollback-*.sqlite"))
    assert len(kept) == 1
    with sqlite3.connect(kept[0]) as db:
        assert (
            db.execute(
                "SELECT count(*) FROM sessions WHERE session_id = 'after-upgrade'"
            ).fetchone()[0]
            == 1
        )
    assert integrity(ledger_of(app_home)) == "ok"


def test_a_kernel_cannot_start_while_an_upgrade_holds_the_home(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    held = subprocess.Popen(
        [sys.executable, str(HOLD), "backup", *upgrade_args(place, app_home, releases)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env_of(tmp_path / "home"),
        cwd=ROOT / "packaging",
    )
    try:
        assert held.stdout is not None
        assert held.stdout.readline().strip() == "held at backup"
        started = subprocess.run(
            [
                str(DEBUG_KERNEL),
                "--app-home",
                str(app_home),
                "--idle-exit",
                "1",
                "--secret-store",
                "vault",
                "--vault-passphrase-file",
                str(passphrase(tmp_path)),
            ],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        assert started.returncode != 0, "a kernel started while the upgrade held the home"
    finally:
        held.send_signal(signal.SIGKILL)
        held.wait(timeout=60)
    kernel_start_once(DEBUG_KERNEL, app_home, passphrase(tmp_path))


def test_a_long_greek_place_name_still_upgrades(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / ("ελληνικά-φάκελος-" * 8) / "place"
    archive, sums = releases["0.1.0"]
    done = run(
        INSTALLER,
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
    )
    assert done.returncode == 0, done.stderr
    app_home = short_home() / "d ελληνικά"
    kernel_start_once(DEBUG_KERNEL, app_home, passphrase(tmp_path))
    upgraded = run(LIFECYCLE, upgrade_args(place, app_home, releases), home)
    assert upgraded.returncode == 0, upgraded.stderr
    assert target(place, "current") == "0.1.1"


def test_the_backup_has_the_owner_only_rights(
    tmp_path: Path, releases: dict[str, tuple[Path, Path]]
) -> None:
    place, app_home = install_old(tmp_path, releases)
    assert run(LIFECYCLE, upgrade_args(place, app_home, releases), tmp_path).returncode == 0
    backups = list((app_home / "state").glob("ledger-backup-*.sqlite"))
    assert len(backups) == 1
    assert stat.S_IMODE(backups[0].stat().st_mode) == 0o600
    assert stat.S_IMODE(ledger_of(app_home).stat().st_mode) == 0o600


def test_the_new_version_is_flushed_to_the_disk_before_the_switch(tmp_path: Path) -> None:
    from lifecycle import sync_tree

    folder = tmp_path / "version"
    (folder / "a" / "b").mkdir(parents=True)
    (folder / "a" / "b" / "x.txt").write_text("x", encoding="utf-8")
    (folder / "y").write_text("y", encoding="utf-8")
    assert sync_tree(folder) == 5


def test_the_hold_option_is_not_part_of_the_program(tmp_path: Path) -> None:
    # The hold of the kill tests lives in the test runner, not in the program the person runs.
    done = run(
        LIFECYCLE,
        [
            "upgrade",
            "--place",
            str(tmp_path / "place"),
            "--archive",
            str(tmp_path / "a.tar.gz"),
            "--sums",
            str(tmp_path / "SHA256SUMS"),
            "--app-home",
            str(tmp_path / "home-of-ours"),
            "--hold-at",
            "trial",
        ],
        tmp_path / "home",
    )
    assert done.returncode == 2
    assert "unrecognized arguments" in done.stderr
