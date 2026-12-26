"""Installation into a chosen folder, with the real command (plan section 16.6, card M8.1)."""

from __future__ import annotations

import os
import shutil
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
    app_home = _home_of_ours(tmp_path / "app home")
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


def _home_of_ours(folder: Path) -> Path:
    """A folder that the kernel would make: the ledger is its mark."""
    (folder / "state").mkdir(parents=True)
    (folder / "state" / "ledger.sqlite").write_bytes(b"not read here")
    return folder


def _uninstall(
    place: Path, app_home: Path, home: Path, *, yes: bool
) -> subprocess.CompletedProcess[str]:
    args = ["uninstall", "--place", str(place), "--app-home", str(app_home), "--remove-data"]
    if yes:
        args.append("--yes")
    return run_installer(args, home, system_path())


def test_a_folder_that_is_not_our_home_is_never_removed(tmp_path: Path) -> None:
    stranger = tmp_path / "stranger"
    stranger.mkdir()
    (stranger / "photo.txt").write_text("keep me\n", encoding="utf-8")
    done = _uninstall(tmp_path / "place", stranger, tmp_path / "home", yes=True)
    assert done.returncode == 2, done.stdout
    assert "ERR_NOT_HOME" in done.stderr
    assert (stranger / "photo.txt").read_text(encoding="utf-8") == "keep me\n"


def test_the_persons_home_and_a_folder_above_it_are_never_removed(tmp_path: Path) -> None:
    person = _home_of_ours(tmp_path / "person")
    done = _uninstall(tmp_path / "place", person, person, yes=True)
    assert done.returncode == 2 and "ERR_NOT_HOME" in done.stderr
    above = _home_of_ours(tmp_path / "above")
    (above / "person").mkdir()
    done = _uninstall(tmp_path / "place", above, above / "person", yes=True)
    assert done.returncode == 2 and "ERR_NOT_HOME" in done.stderr
    assert (above / "state" / "ledger.sqlite").is_file()


def test_a_link_is_never_followed_for_removal(tmp_path: Path) -> None:
    real = _home_of_ours(tmp_path / "real")
    link = tmp_path / "link"
    link.symlink_to(real)
    done = _uninstall(tmp_path / "place", link, tmp_path / "home", yes=True)
    assert done.returncode == 2 and "ERR_NOT_HOME" in done.stderr
    assert (real / "state" / "ledger.sqlite").is_file()


def test_the_place_of_the_program_is_never_the_home(tmp_path: Path) -> None:
    place = _home_of_ours(tmp_path / "place")
    done = _uninstall(place, place, tmp_path / "home", yes=True)
    assert done.returncode == 2 and "ERR_NOT_HOME" in done.stderr
    assert (place / "state" / "ledger.sqlite").is_file()


def test_a_running_kernel_of_the_home_stops_the_removal(tmp_path: Path) -> None:
    import fcntl

    app_home = _home_of_ours(tmp_path / "running")
    (app_home / "run").mkdir()
    with (app_home / "run" / "kernel.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        done = _uninstall(tmp_path / "place", app_home, tmp_path / "home", yes=True)
    assert done.returncode == 2 and "ERR_KERNEL_RUNNING" in done.stderr
    assert (app_home / "state" / "ledger.sqlite").is_file()


def test_the_list_counts_the_files_and_does_not_name_each_one(tmp_path: Path) -> None:
    app_home = _home_of_ours(tmp_path / "many")
    for number in range(3000):
        (app_home / "store" / f"blob-{number:05d}.bin").parent.mkdir(exist_ok=True)
        (app_home / "store" / f"blob-{number:05d}.bin").write_bytes(b"x")
    done = _uninstall(tmp_path / "place", app_home, tmp_path / "home", yes=False)
    assert done.returncode == 3, done.stderr
    assert "3001 files" in done.stderr
    assert len(done.stderr.splitlines()) < 12
    assert (app_home / "store" / "blob-00000.bin").is_file()


def test_a_machine_of_another_kind_is_refused_before_anything_is_written(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    from contents import Refused
    from installer import install

    archive, sums = archive_and_sums
    place = tmp_path / "never written"
    with pytest.raises(Refused) as caught:
        install(archive, sums, place, system_path(), here=("Linux", "x86_64"))
    assert caught.value.code == "ERR_PLATFORM"
    assert "macos-arm64" in str(caught.value) and "linux-x86_64" in str(caught.value)
    assert not place.exists()


def test_the_venv_names_its_python_and_takes_no_system_packages(
    tmp_path: Path, archive_and_sums: tuple[Path, Path]
) -> None:
    archive, sums = archive_and_sums
    home = tmp_path / "home"
    home.mkdir()
    place = tmp_path / "place"
    done = run_installer(
        ["install", "--archive", str(archive), "--sums", str(sums), "--place", str(place)],
        home,
        system_path(),
    )
    assert done.returncode == 0, done.stderr
    config = (place / "current" / ".venv" / "pyvenv.cfg").read_text(encoding="utf-8")
    assert "include-system-site-packages = false" in config
    assert "version = 3.12." in config
    assert f"home = {Path(shutil.which('python3.12', path=system_path()) or '').parent}" in config


def test_the_python_of_the_installation_imports_the_libraries_of_the_program(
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
    empty_home = tmp_path / "empty home"
    empty_home.mkdir()
    done = subprocess.run(
        [
            str(place / "current" / ".venv" / "bin" / "python"),
            "-c",
            "import pydantic, yaml; print(pydantic.VERSION)",
        ],
        capture_output=True,
        text=True,
        env={"HOME": str(empty_home), "PATH": system_path(), "LANG": "en_US.UTF-8"},
        cwd=tmp_path,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip()


def test_workspace_links_point_at_the_package_beside_them(tmp_path: Path) -> None:
    from installer import link_workspaces

    folder = tmp_path / "versions" / "0.1.0"
    source = folder / "packages" / "cli" / "src"
    source.mkdir(parents=True)
    (source / "bin.ts").write_text("export {};\n", encoding="utf-8")
    assert link_workspaces(folder, {"@harness/cli": "packages/cli"}) == 1
    link = folder / "node_modules" / "@harness" / "cli"
    assert link.is_symlink()
    assert (link / "src" / "bin.ts").read_text(encoding="utf-8") == "export {};\n"
    assert link.resolve() == (folder / "packages" / "cli").resolve()


def test_a_workspace_link_outside_the_packages_is_refused(tmp_path: Path) -> None:
    from contents import Refused
    from installer import link_workspaces

    with pytest.raises(Refused) as caught:
        link_workspaces(tmp_path, {"@harness/x": "../../etc"})
    assert caught.value.code == "ERR_UNSAFE"
    assert not (tmp_path / "node_modules").exists()
