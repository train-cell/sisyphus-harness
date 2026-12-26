"""Installation into a chosen folder, with the real command (plan section 16.6, card M8.1)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from conftest_archive import build_archive

from conftest import PACKAGING, ROOT

INSTALLER = PACKAGING / "installer.py"
GREEK_PLACE = "εγκατάσταση με κενό"


@pytest.fixture(scope="module")
def archive_and_sums(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path]:
    return build_archive(tmp_path_factory.mktemp("release"))


def run_installer(args: list[str], home: Path, path: str) -> subprocess.CompletedProcess[str]:
    env = {"HOME": str(home), "PATH": path, "LANG": "en_US.UTF-8"}
    return subprocess.run(
        [sys.executable, str(INSTALLER), *args],
        capture_output=True,
        text=True,
        env=env,
        check=False,
        cwd=ROOT / "packaging",
    )


def system_path() -> str:
    return os.environ.get("PATH", "/usr/bin:/bin")


def snapshot(folder: Path) -> dict[str, str]:
    return {
        str(path.relative_to(folder)): path.read_text(errors="replace") if path.is_file() else "dir"
        for path in sorted(folder.rglob("*"))
    }


def test_installs_into_a_folder_with_a_space_and_greek_letters(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    home = tmp_path / "home"
    home.mkdir()
    (home / ".zshrc").write_text("export KEEP=1\n", encoding="utf-8")
    before = snapshot(home)
    place = tmp_path / GREEK_PLACE
    done = run_installer(
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
        system_path(),
    )
    assert done.returncode == 0, done.stderr
    assert snapshot(home) == before, "the install changed a file outside its folder"
    current = place / "current"
    assert current.is_symlink()
    assert (current / "bin" / "harness-kernel").stat().st_mode & 0o111
    assert (current / ".venv" / "bin" / "python").exists()
    assert (current / "release.json").is_file()
    assert f'export PATH="{current}/bin:$PATH"' in done.stdout
    assert "nothing else was changed" in done.stdout


def test_a_wrong_sum_changes_nothing(tmp_path: Path, archive_and_sums: tuple[Path, Path]) -> None:
    archive, _sums = archive_and_sums
    bad = tmp_path / "SHA256SUMS"
    bad.write_text(f"{'0' * 64}  {archive.name}\n", encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    done = run_installer(
        ["install", "--archive", str(archive), "--sums", str(bad), "--place", str(place)],
        home,
        system_path(),
    )
    assert done.returncode == 2
    assert "ERR_SUM" in done.stderr
    assert not place.exists()


def test_missing_node_says_what_to_do_and_changes_nothing(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    only_python = tmp_path / "only python"
    only_python.mkdir()
    python = subprocess.run(
        ["/bin/sh", "-c", "command -v python3.12"], capture_output=True, text=True, check=True
    ).stdout.strip()
    (only_python / "python3.12").symlink_to(python)
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    done = run_installer(
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
        str(only_python),
    )
    assert done.returncode == 2
    assert "ERR_RUNTIME" in done.stderr
    assert "Node" in done.stderr
    assert not place.exists()


def test_a_second_install_of_the_same_version_is_refused(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    args = ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)]
    assert run_installer(args, home, system_path()).returncode == 0
    again = run_installer(args, home, system_path())
    assert again.returncode == 2
    assert "ERR_ALREADY" in again.stderr


def test_uninstall_keeps_the_data_and_says_where_it_is(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    assert (
        run_installer(
            ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
            home,
            system_path(),
        ).returncode
        == 0
    )
    app_home = tmp_path / "app home ελληνικά"
    (app_home / "state").mkdir(parents=True)
    (app_home / "state" / "ledger.sqlite").write_bytes(b"data the person made")
    done = run_installer(
        ["uninstall", "--place", str(place), "--app-home", str(app_home)], home, system_path()
    )
    assert done.returncode == 0, done.stderr
    assert not (place / "current").exists()
    assert (app_home / "state" / "ledger.sqlite").read_bytes() == b"data the person made"
    assert str(app_home) in done.stdout


def test_removing_the_data_needs_a_list_and_a_yes(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    run_installer(
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
        system_path(),
    )
    app_home = tmp_path / "app home"
    app_home.mkdir()
    (app_home / "note.txt").write_text("keep until the yes\n", encoding="utf-8")
    asked = run_installer(
        ["uninstall", "--place", str(place), "--app-home", str(app_home), "--remove-data"],
        home,
        system_path(),
    )
    assert asked.returncode == 3
    assert str(app_home) in asked.stderr
    assert (app_home / "note.txt").exists()
    done = run_installer(
        [
            "uninstall",
            "--place",
            str(place),
            "--app-home",
            str(app_home),
            "--remove-data",
            "--yes",
        ],
        home,
        system_path(),
    )
    assert done.returncode == 0, done.stderr
    assert not app_home.exists()
