"""Upgrade and rollback of an installation (plan section 16.6, Appendix A "Migration contract").

    python3.12 lifecycle.py upgrade --place FOLDER --archive A --sums S --app-home FOLDER
        [--resume] [--secret-store KIND --vault-passphrase-file FILE]
    python3.12 lifecycle.py rollback --place FOLDER --app-home FOLDER [--yes]

Every check comes first: the sums, the archive, a kernel that still runs, a newer ledger, the free
space. Then the steps run one at a time, and each one is written to a journal before the next:
backup, staged, trial, switched, migrated. A kill at any step leaves one complete version and a
journal that names the next step. `--resume` finishes the job or takes it back.
"""

from __future__ import annotations

import argparse
import datetime
import fcntl
import json
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from pathlib import Path

from archive import check_sum, entries, read_member
from contents import Refused
from installer import find_node, find_python, link_current, unpack_version

STEPS = ("backup", "staged", "trial", "switched", "migrated")
LEDGER = Path("state") / "ledger.sqlite"
JOURNAL = Path("state") / "journal.json"
KERNEL = Path("bin") / "harness-kernel"
TRIAL_LIMIT_S = 600


def _stamp() -> str:
    return (
        datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:8]
    )


def _write_json(path: Path, data: dict[str, object]) -> None:
    temporary = path.with_name(path.name + ".partial")
    with temporary.open("w", encoding="utf-8") as handle:
        handle.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(path)


def _read_json(path: Path) -> dict[str, object]:
    return json.loads(path.read_text(encoding="utf-8"))  # type: ignore[no-any-return]


def _ledger_newest(ledger: Path) -> int | None:
    """The newest migration a ledger has, read without changing the file."""
    with sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as db:
        row = db.execute("SELECT max(version) FROM schema_migrations").fetchone()
    return None if row[0] is None else int(row[0])


def _integrity(ledger: Path) -> str:
    with sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as db:
        return str(db.execute("PRAGMA integrity_check").fetchone()[0])


def _current_version(place: Path) -> str | None:
    link = place / "current"
    return link.resolve().name if link.is_symlink() else None


def _kernel_running(app_home: Path) -> bool:
    """True while a kernel holds the instance lock of the home: the kernel's own lock."""
    lock = app_home / "run" / "kernel.lock"
    if not lock.is_file():
        return False
    with lock.open("rb") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(handle, fcntl.LOCK_UN)
    return False


def _complete(folder: Path) -> bool:
    return (
        (folder / KERNEL).is_file()
        and (folder / ".venv" / "bin" / "python").exists()
        and (folder / "release.json").is_file()
    )


def _check_ready(place: Path, app_home: Path, release: dict[str, object], size: int) -> str:
    """Every refusal of an upgrade, before the first change. Returns the version that is running."""
    current = _current_version(place)
    if current is None:
        raise Refused("ERR_NOT_INSTALLED", f"no installation in {place}: install first")
    if current == release["version"]:
        raise Refused("ERR_ALREADY", f"{current} is already the running version")
    if _kernel_running(app_home):
        raise Refused("ERR_KERNEL_RUNNING", "a kernel of this home runs: stop it, then upgrade")
    ledger = app_home / LEDGER
    if ledger.is_file():
        newest = _ledger_newest(ledger)
        if newest is not None and newest > int(release["program_schema"]):  # type: ignore[call-overload]
            raise Refused(
                "ERR_NEWER_LEDGER",
                f"the ledger has migration {newest}, this program knows up to "
                f"{release['program_schema']}: a newer program made it",
            )
        needed = 2 * ledger.stat().st_size + size + (64 << 20)
    else:
        needed = size + (64 << 20)
    probe = app_home if app_home.is_dir() else place
    if shutil.disk_usage(probe).free < needed:
        raise Refused("ERR_NO_SPACE", f"{needed} bytes are needed free beside {probe}")
    return current


def _backup(app_home: Path, from_version: str) -> Path | None:
    """VACUUM INTO beside the ledger, checked, then renamed: a half copy has no final name."""
    ledger = app_home / LEDGER
    if not ledger.is_file():
        return None
    final = app_home / "state" / f"ledger-backup-{from_version}-{_stamp()}.sqlite"
    partial = final.with_name(final.name + ".partial")
    partial.unlink(missing_ok=True)
    try:
        with sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as db:
            db.execute("VACUUM INTO ?", (str(partial),))
    except sqlite3.Error as error:
        partial.unlink(missing_ok=True)
        raise Refused("ERR_DISK", f"the backup could not be written: {error}") from error
    if _integrity(partial) != "ok":
        partial.unlink(missing_ok=True)
        raise Refused("ERR_BACKUP", "the backup does not pass the integrity check")
    partial.replace(final)
    return final


def _trial(place: Path, version: str, backup: Path) -> None:
    """The new program opens a copy of the backup, and that copy must have the new schema."""
    trial = place / f".trial-{uuid.uuid4().hex}"
    try:
        (trial / "state").mkdir(parents=True)
        shutil.copy2(backup, trial / LEDGER)
        secret = trial / "passphrase.txt"
        secret.write_text(secrets.token_hex(24) + "\n", encoding="utf-8")
        done = subprocess.run(
            [
                str(place / "versions" / version / KERNEL),
                "--app-home",
                str(trial),
                "--idle-exit",
                "1",
                "--secret-store",
                "vault",
                "--vault-passphrase-file",
                str(secret),
            ],
            capture_output=True,
            text=True,
            timeout=TRIAL_LIMIT_S,
            check=False,
        )
        if done.returncode != 0:
            raise Refused("ERR_TRIAL", f"the new version did not open a copy: {done.stderr[-300:]}")
        expected = int(_read_json(place / "versions" / version / "release.json")["program_schema"])  # type: ignore[call-overload]
        if _integrity(trial / LEDGER) != "ok" or _ledger_newest(trial / LEDGER) != expected:
            raise Refused("ERR_TRIAL", "the copy did not reach the schema of the new version")
    finally:
        shutil.rmtree(trial, ignore_errors=True)


def _switch(place: Path, from_version: str, version: str) -> None:
    """`previous` first, then `current`: each one is one rename, so a kill leaves a whole link."""
    if _current_version(place) == version:
        return
    temporary = place / f".previous-{uuid.uuid4().hex}"
    temporary.symlink_to(Path("versions") / from_version)
    temporary.replace(place / "previous")
    link_current(place, version)


def _migrate(place: Path, app_home: Path, options: list[str]) -> None:
    """The new program starts on the real home once, and the ledger reaches its schema."""
    if not (app_home / LEDGER).is_file():
        return
    done = subprocess.run(
        [
            str(place / "current" / KERNEL),
            "--app-home",
            str(app_home),
            "--idle-exit",
            "1",
            *options,
        ],
        capture_output=True,
        text=True,
        timeout=TRIAL_LIMIT_S,
        check=False,
    )
    if done.returncode != 0:
        raise Refused("ERR_MIGRATION", f"the migration did not finish: {done.stderr[-300:]}")


def _undo_before_switch(place: Path, app_home: Path, version: str, backup: Path | None) -> None:
    """A failure before the switch: the old version stays, the new one and the journal go."""
    shutil.rmtree(place / "versions" / version, ignore_errors=True)
    for leftover in place.glob(".trial-*"):
        shutil.rmtree(leftover, ignore_errors=True)
    for leftover in place.glob(".staging-*"):
        shutil.rmtree(leftover, ignore_errors=True)
    (place / JOURNAL).unlink(missing_ok=True)
    if backup is not None and backup.exists():
        backup.unlink()
    for partial in (app_home / "state").glob("ledger-backup-*.partial"):
        partial.unlink(missing_ok=True)


def _hold(step: str, hold_at: str | None) -> None:
    """`--hold-at STEP` makes the program wait after that step, so that a test can end it there."""
    if hold_at == step:
        sys.stdout.write(f"held at {step}\n")
        sys.stdout.flush()
        while True:
            time.sleep(60)


def upgrade(
    place: Path,
    archive: Path,
    sums: Path,
    app_home: Path,
    *,
    resume: bool = False,
    hold_at: str | None = None,
    options: list[str] | None = None,
) -> str:
    """Moves the installation to the version of the archive. Returns the new version."""
    digest = check_sum(archive, sums)
    entries(archive)
    release = json.loads(read_member(archive, "release.json"))
    version = str(release["version"])
    kernel_options = options or []
    journal_path = place / JOURNAL
    if journal_path.exists():
        if not resume:
            raise Refused(
                "ERR_JOURNAL", "an upgrade is unfinished: run with --resume, or roll back"
            )
        journal = _read_json(journal_path)
        if journal["to"] != version:
            raise Refused("ERR_JOURNAL", f"the unfinished upgrade goes to {journal['to']}")
        if _kernel_running(app_home):
            raise Refused("ERR_KERNEL_RUNNING", "a kernel of this home runs: stop it, then resume")
    else:
        if resume:
            raise Refused("ERR_JOURNAL", "there is no unfinished upgrade to resume")
        from_version = _check_ready(place, app_home, release, archive.stat().st_size)
        journal = {
            "from": from_version,
            "to": version,
            "archive_sha256": digest,
            "steps": [],
            "backup": None,
            "started_utc": _stamp(),
        }
        (place / "state").mkdir(exist_ok=True)
        _write_json(journal_path, journal)
    backup_path = Path(str(journal["backup"])) if journal["backup"] else None
    done_steps: list[str] = list(journal["steps"])  # type: ignore[call-overload]
    try:
        for step in STEPS:
            if step in done_steps:
                continue
            if step == "backup":
                found = _backup(app_home, str(journal["from"]))
                backup_path = found
                journal["backup"] = str(found) if found is not None else None
            elif step == "staged":
                _stage(archive, place, version)
            elif step == "trial":
                if backup_path is not None:
                    _trial(place, version, backup_path)
            elif step == "switched":
                _switch(place, str(journal["from"]), version)
            elif step == "migrated":
                _migrate(place, app_home, kernel_options)
            done_steps.append(step)
            journal["steps"] = done_steps
            _write_json(journal_path, journal)
            _hold(step, hold_at)
    except Refused as error:
        if _current_version(place) != version:
            _undo_before_switch(place, app_home, version, backup_path)
        else:
            _restore_old(place, app_home, str(journal["from"]), backup_path)
        raise error
    _finish(place, version, digest, journal)
    return version


def _stage(archive: Path, place: Path, version: str) -> None:
    folder = place / "versions" / version
    if folder.exists() and _complete(folder):
        return
    if folder.exists():
        shutil.rmtree(folder)
    (place / "versions").mkdir(exist_ok=True)
    unpack_version(
        archive, folder, find_node(os.environ.get("PATH")), find_python(os.environ.get("PATH"))
    )


def _put_back(backup: Path, ledger: Path) -> None:
    """Replaces the ledger with a copy of the backup. Its WAL and shared memory files go too."""
    temporary = ledger.with_name(ledger.name + ".restore")
    shutil.copy2(backup, temporary)
    for sidecar in ("-wal", "-shm"):
        ledger.with_name(ledger.name + sidecar).unlink(missing_ok=True)
    temporary.replace(ledger)


def _restore_old(place: Path, app_home: Path, from_version: str, backup: Path | None) -> None:
    """After a failed migration: the backup goes back, and the old version runs again."""
    if backup is not None and backup.is_file():
        _put_back(backup, app_home / LEDGER)
    link_current(place, from_version)
    (place / JOURNAL).unlink(missing_ok=True)


def _finish(place: Path, version: str, digest: str, journal: dict[str, object]) -> None:
    receipt = {
        "version": version,
        "archive_sha256": digest,
        "installed_utc": _stamp(),
        "previous": journal["from"],
        "backup": journal["backup"],
    }
    _write_json(place / "state" / "receipt.json", receipt)
    (place / JOURNAL).unlink(missing_ok=True)


def _changes(backup: Path, ledger: Path) -> list[str]:
    """What the ledger has more of than the backup: named table by table, for the person to see."""
    named: list[str] = []
    with (
        sqlite3.connect(f"file:{backup}?mode=ro", uri=True) as old,
        sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as new,
    ):
        tables = [
            row[0]
            for row in old.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' "
                "AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'"
            )
        ]
        for table in tables:
            before = int(old.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])
            after = int(new.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])
            if after != before:
                named.append(f"{table}: {after - before:+d} rows since the upgrade")
    return named


def rollback(place: Path, app_home: Path, *, confirmed: bool) -> list[str]:
    """Gives back the previous version and its ledger. Without a yes it names what it loses."""
    previous = place / "previous"
    if not previous.is_symlink() or not _complete(previous.resolve()):
        raise Refused("ERR_NO_PREVIOUS", "there is no complete previous version to go back to")
    if (place / JOURNAL).exists():
        raise Refused("ERR_JOURNAL", "an upgrade is unfinished: resume it before a rollback")
    receipt = _read_json(place / "state" / "receipt.json")
    backup = Path(str(receipt["backup"])) if receipt.get("backup") else None
    ledger = app_home / LEDGER
    named: list[str] = []
    if backup is not None and ledger.is_file():
        if not backup.is_file():
            raise Refused("ERR_NO_BACKUP", f"the backup {backup.name} is gone: nothing to restore")
        named = _changes(backup, ledger)
    if not confirmed:
        listing = "\n".join(named) if named else "nothing since the upgrade"
        raise Refused("ERR_CONFIRM", f"rollback would lose:\n{listing}\nrun again with --yes")
    if _kernel_running(app_home):
        raise Refused("ERR_KERNEL_RUNNING", "a kernel of this home runs: stop it, then roll back")
    if ledger.is_file():
        kept = app_home / "state" / f"ledger-before-rollback-{_stamp()}.sqlite"
        with sqlite3.connect(f"file:{ledger}?mode=ro", uri=True) as db:
            db.execute("VACUUM INTO ?", (str(kept),))
    if backup is not None:
        _put_back(backup, ledger)
    target = previous.resolve().name
    link_current(place, target)
    receipt["version"] = target
    _write_json(place / "state" / "receipt.json", receipt)
    return named


def _options(args: argparse.Namespace) -> list[str]:
    options: list[str] = []
    if args.secret_store:
        options += ["--secret-store", args.secret_store]
    if args.vault_passphrase_file:
        options += ["--vault-passphrase-file", str(args.vault_passphrase_file)]
    return options


def main(argv: list[str] | None = None) -> int:
    import argparse as _argparse

    parser = _argparse.ArgumentParser(prog="lifecycle.py")
    commands = parser.add_subparsers(dest="command", required=True)
    up = commands.add_parser("upgrade")
    up.add_argument("--place", type=Path, required=True)
    up.add_argument("--archive", type=Path, required=True)
    up.add_argument("--sums", type=Path, required=True)
    up.add_argument("--app-home", type=Path, required=True)
    up.add_argument("--resume", action="store_true")
    up.add_argument("--hold-at", choices=STEPS)
    up.add_argument("--secret-store", choices=["system", "vault"])
    up.add_argument("--vault-passphrase-file", type=Path)
    back = commands.add_parser("rollback")
    back.add_argument("--place", type=Path, required=True)
    back.add_argument("--app-home", type=Path, required=True)
    back.add_argument("--yes", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "upgrade":
            version = upgrade(
                args.place,
                args.archive,
                args.sums,
                args.app_home,
                resume=args.resume,
                hold_at=args.hold_at,
                options=_options(args),
            )
            print(f"upgraded to {version}")
            return 0
        named = rollback(args.place, args.app_home, confirmed=args.yes)
        for item in named:
            print(item)
        print("rolled back; the previous version runs again")
        return 0
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 3 if error.code == "ERR_CONFIRM" else 2


if __name__ == "__main__":
    raise SystemExit(main())
