"""What lies on the drive when the power goes (plan section 16.6, review point 13).

A kill leaves everything that was written, and a loss of power only what the drive has taken. So a
name may be given only to what lies on the drive, and the next step may begin only when the name
lies there too. Here the order of a real run is read, because nobody can switch the power off."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
from conftest_archive import build_archive
from contents import ROOT, program_schema
from installed import INSTALLER, LIFECYCLE, Life, old_ledger

NOW = program_schema(ROOT)
RECORDER = Path(__file__).resolve().parent / "on_the_drive.py"
Event = tuple[str, str, str]


def events_of(life: Life, script: Path, *words: object) -> list[Event]:
    told = life.person / "events.json"
    done = subprocess.run(
        [sys.executable, str(RECORDER), str(told), str(script), *map(str, words)],
        capture_output=True,
        text=True,
        env=life.environment,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    return [(kind, one, other) for kind, one, other in json.loads(told.read_text("utf-8"))]


def check_the_order(events: list[Event], ours: tuple[Path, ...]) -> int:
    """Each rename below `ours`: what gets the name is on the drive, and then the name is."""
    folders = tuple(str(folder.resolve()) for folder in ours)
    count = 0
    for number, (kind, source, given) in enumerate(events):
        folder = str(Path(given).parent.resolve())
        if kind != "rename" or not folder.startswith(folders):
            continue
        count += 1
        before, after = events[:number], events[number + 1 :]
        # A link has no bytes of its own: its rename names the folder that it leads to.
        is_link = Path(source).name[0] != "." and Path(source).parent.name == "versions"
        if not is_link:
            written = [n for n, e in enumerate(before) if e[0] == "written" and e[1] == source]
            drive = [n for n, e in enumerate(before) if e[:2] == ("drive", source)]
            assert drive and (not written or drive[-1] > written[-1]), f"{given} was not flushed"
        for step in after:
            if step[:2] == ("drive", folder):
                break
            assert step[0] not in ("rename", "starts"), f"{step} before {given} had its name"
        else:
            raise AssertionError(f"the name {given} was never given to the drive")
    return count


@pytest.fixture(scope="module")
def life(tmp_path_factory: pytest.TempPathFactory) -> Life:
    return Life.begin(tmp_path_factory.mktemp("life"))


def test_install_upgrade_and_rollback_name_only_what_is_on_the_drive(
    life: Life, tmp_path: Path
) -> None:
    old = build_archive(tmp_path / "old", "0.1.0", small=True, schema=NOW - 1)
    new = build_archive(tmp_path / "new", "0.1.1", small=True)
    place = ("--place", life.place)
    installed = events_of(life, INSTALLER, "install", "--archive", old[0], "--sums", old[1], *place)
    # The version, the receipt and the link.
    assert check_the_order(installed, (life.place,)) == 3
    old_ledger(life, NOW - 1, "before")
    words = ("upgrade", "--archive", new[0], "--sums", new[1], *place)
    upgraded = events_of(life, LIFECYCLE, *words)
    # The journal, the backup, the version, the two links and the receipt.
    assert check_the_order(upgraded, (life.place, life.app_home)) == 6
    back = events_of(life, LIFECYCLE, "rollback", *place, "--yes")
    # The journal twice, the kept ledger, the ledger, the link and the receipt.
    assert check_the_order(back, (life.place, life.app_home)) == 6


def test_every_file_of_a_version_is_flushed_before_its_folder_has_the_name(
    tmp_path: Path,
) -> None:
    life = Life.begin(tmp_path)
    archive, sums = build_archive(tmp_path / "release", "0.1.0", small=True)
    events = events_of(
        life, INSTALLER, "install", "--archive", archive, "--sums", sums, "--place", life.place
    )
    version = life.place.resolve() / "versions" / "0.1.0"
    named = next(n for n, e in enumerate(events) if e[0] == "rename" and e[2] == str(version))
    staging = events[named][1]
    flushed = {e[1].removeprefix(staging) for e in events[:named] if e[0] == "flushed"}
    files = {
        str(path).removeprefix(str(version))
        for path in version.rglob("*")
        if path.is_dir() or not path.is_symlink()
    }
    assert files and files <= flushed
