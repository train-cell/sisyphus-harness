"""Installation into a chosen folder and its removal, with the real commands (plan section 16.6,
card M8.1, review points 8, 9, 13 and 14)."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import resource
import shlex
import shutil
import signal
import subprocess
import sys
from pathlib import Path

import installer
import pytest
from conftest_archive import build_archive
from contents import Refused
from installed import INSTALLER, Archive, Life, running_kernel, steps_of, stopped
from installer import find_node, find_python, install, link_workspaces
from place import strangers


@pytest.fixture(scope="module")
def release(tmp_path_factory: pytest.TempPathFactory) -> Archive:
    return build_archive(tmp_path_factory.mktemp("release"), small=True)


@pytest.fixture
def life(tmp_path: Path) -> Life:
    return Life.begin(tmp_path)


def home_of_ours(folder: Path) -> Path:
    """A home as the kernel leaves it: the word of its birth beside the ledger."""
    (folder / "state").mkdir(parents=True)
    (folder / "state" / "created").write_text("created 2026-12-26T00:00:00.000Z\n")
    (folder / "state" / "ledger.sqlite").write_bytes(b"not read here")
    return folder


def with_home(life: Life, folder: Path) -> Life:
    return Life(life.person, life.place, folder, life.temporary)


# --- install --------------------------------------------------------------------------------------


def test_installs_into_a_folder_with_a_space_and_greek_letters(
    life: Life, release: Archive
) -> None:
    (life.person / ".zshrc").write_text("export KEEP=1\n", encoding="utf-8")
    done = life.install(release)
    assert done.code == 0, done.err
    assert [path.name for path in life.person.rglob("*")] == [".zshrc"]
    assert (life.person / ".zshrc").read_text(encoding="utf-8") == "export KEEP=1\n"
    assert life.version() == "0.1.0" and life.version("previous") is None
    current = life.place / "current"
    assert (current / "bin" / "harness-kernel").stat().st_mode & 0o111
    assert f'export PATH="{current}/bin:$PATH"' in done.out
    assert "nothing else was changed" in done.out
    assert strangers(life.place) == []
    receipt = json.loads((life.place / "state" / "receipt.json").read_text(encoding="utf-8"))
    assert receipt["archive_sha256"] == hashlib.sha256(release[0].read_bytes()).hexdigest()


def test_the_line_for_the_path_works_in_a_shell_whatever_the_folder_is_called(
    tmp_path: Path, release: Archive
) -> None:
    life = Life.begin(tmp_path)
    life.place = tmp_path / 'a "quoted" $HOME `id` \\ folder'
    done = life.install(release)
    assert done.code == 0, done.err
    line = next(line for line in done.out.splitlines() if line.startswith("export PATH="))
    shown = subprocess.run(
        ["/bin/sh", "-c", f'{line}\nprintf %s "$PATH"'],
        capture_output=True,
        text=True,
        env={"PATH": "/usr/bin", "HOME": str(life.person)},
        check=True,
    )
    assert shown.stdout == f"{life.place.resolve()}/current/bin:/usr/bin"


def test_a_wrong_sum_changes_nothing(life: Life, release: Archive, tmp_path: Path) -> None:
    bad = tmp_path / "SHA256SUMS"
    bad.write_text(f"{'0' * 64}  {release[0].name}\n", encoding="utf-8")
    done = life.install((release[0], bad))
    assert done.code == 2 and "ERR_SUM" in done.err
    assert not life.place.exists()


def test_missing_node_says_what_to_do_and_changes_nothing(life: Life, release: Archive) -> None:
    only_python = life.temporary / "only python"
    only_python.mkdir()
    (only_python / "python3.12").symlink_to(str(shutil.which("python3.12")))
    with pytest.raises(Refused) as caught:
        install(*release, life.place, str(only_python))
    assert caught.value.code == "ERR_RUNTIME" and "Node" in caught.value.message
    assert not life.place.exists()


def test_a_second_install_is_refused_and_changes_nothing(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    before = life.files()
    again = life.install(release)
    assert again.code == 2 and "ERR_ALREADY" in again.err
    assert life.files() == before


def test_a_folder_with_other_things_is_not_taken(life: Life, release: Archive) -> None:
    (life.place / "versions").mkdir(parents=True)
    (life.place / "versions" / "my book.txt").write_text("chapter one\n", encoding="utf-8")
    before = life.files()
    done = life.install(release)
    assert done.code == 2 and "ERR_PLACE" in done.err and "my book.txt" in done.err
    assert life.files() == before


def test_a_place_that_cannot_stand_in_a_path_is_refused(life: Life, release: Archive) -> None:
    life.place = life.place.with_name("a:b")
    done = life.install(release)
    assert done.code == 2 and "ERR_PLACE" in done.err
    assert not life.place.exists()


def test_a_place_that_may_not_be_written_is_said_in_words(life: Life, release: Archive) -> None:
    life.place.parent.mkdir(parents=True)
    life.place.parent.chmod(0o500)
    try:
        done = life.install(release)
    finally:
        life.place.parent.chmod(0o700)
    assert done.code == 2 and "ERR_DISK" in done.err and "Traceback" not in done.err


def test_a_folder_that_others_can_write_into_is_refused(life: Life, release: Archive) -> None:
    """Whoever can write there can put another program behind the name of this one."""
    life.place.mkdir(parents=True)
    for right in (0o777, 0o720):
        life.place.chmod(right)
        done = life.install(release)
        assert done.code == 2 and "ERR_PLACE" in done.err and "chmod go-w" in done.err
        assert list(life.place.iterdir()) == []
    # One that belongs to somebody else, whom nobody has to trust: this one is of root, and empty.
    life.place = Path("/private/var/empty")
    done = life.install(release)
    assert done.code == 2 and "ERR_PLACE" in done.err and "somebody else" in done.err


def test_a_folder_below_one_that_others_can_write_into_is_refused(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    """They cannot write into the place, but they can move it away and put their own one there."""
    shared = tmp_path / "shared"
    life.place = shared / "mine" / "program"
    for made in (False, True):
        life.place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if made:
            life.place.mkdir(mode=0o700)
        shared.chmod(0o777)
        done = life.install(release)
        assert done.code == 2 and "ERR_PLACE" in done.err, made
        assert (
            f"everybody can write into {shared.resolve()}" in done.err and "chmod o-w" in done.err
        )
        assert life.place.exists() == made and not list(life.place.glob("*"))


@pytest.mark.parametrize("right", [0o1777, 0o775])
def test_a_folder_below_one_like_tmp_or_one_of_a_group_is_taken(
    life: Life, release: Archive, tmp_path: Path, right: int
) -> None:
    """In `/tmp` only the owner of a thing can move it, and those of Homebrew belong to a group."""
    shared = tmp_path / "shared"
    shared.mkdir()
    shared.chmod(right)
    life.place = shared / "program"
    assert life.install(release).code == 0
    assert life.version() == "0.1.0"


def test_nobody_else_can_change_the_program_whatever_the_shell_allows(
    life: Life, release: Archive
) -> None:
    before = os.umask(0)
    try:
        assert life.install(release).code == 0
    finally:
        os.umask(before)
    paths = [life.place.parent, life.place, *life.place.rglob("*")]
    open_ = [path for path in paths if not path.is_symlink() and path.stat().st_mode & 0o022]
    assert open_ == []


def test_a_version_that_is_a_link_belongs_to_somebody_else(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "mine.txt").write_text("mine", encoding="utf-8")
    (life.place / "versions").mkdir(parents=True)
    (life.place / "versions" / "0.1.0").symlink_to(elsewhere)
    done = life.install(release)
    assert done.code == 2 and "ERR_PLACE" in done.err and "versions/0.1.0" in done.err
    assert life.uninstall().code == 0
    assert (elsewhere / "mine.txt").read_text(encoding="utf-8") == "mine"


def test_too_little_room_is_said_before_the_first_file(
    life: Life, release: Archive, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nobody has a release as large as a disk, so more is kept free than this disk has."""
    life.place.parent.mkdir(parents=True)
    monkeypatch.setattr(installer, "RESERVE", shutil.disk_usage(life.place.parent).total)
    with pytest.raises(Refused) as caught:
        install(*release, life.place, os.environ["PATH"])
    assert caught.value.code == "ERR_NO_SPACE" and "are free" in str(caught.value)
    assert not life.place.exists()


def test_a_disk_that_is_full_in_the_middle_leaves_nothing(life: Life, release: Archive) -> None:
    # stands in: a full disk. This computer cannot fill one without rights, so each file that the
    # install writes ends at one kilobyte. The private copy of the archive is the first of them.
    def full() -> None:
        resource.setrlimit(resource.RLIMIT_FSIZE, (1024, 1024))
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)

    words = ("install", "--archive", release[0], "--sums", release[1], "--place", life.place)
    done = subprocess.run(
        [sys.executable, str(INSTALLER), *map(str, words)],
        capture_output=True, text=True, env=life.environment, preexec_fn=full, check=False,
    )  # fmt: skip
    assert done.returncode == 2 and "ERR_DISK" in done.stderr, done.stderr
    assert not life.place.exists() and list(life.temporary.iterdir()) == []
    assert life.install(release).code == 0


def test_a_machine_of_another_kind_is_refused_before_anything_is_written(
    life: Life, release: Archive
) -> None:
    with pytest.raises(Refused) as caught:
        install(*release, life.place, os.environ["PATH"], here=("Linux", "x86_64"))
    assert caught.value.code == "ERR_PLATFORM"
    assert "macos-arm64" in str(caught.value) and "linux-x86_64" in str(caught.value)
    assert not life.place.exists()


def test_two_installs_at_once_do_not_mix(life: Life, release: Archive) -> None:
    words = ("install", "--archive", release[0], "--sums", release[1], "--place", life.place)
    other = Life.begin(life.temporary)
    steps = steps_of(other, INSTALLER, *words[:-1], other.place)
    inside = next(n for n, step in enumerate(steps) if "unpack_version" in step)
    with stopped(life, INSTALLER, inside, *words) as first:
        # The refusal of the second one leaves the lock of the first where it is.
        for late in (life.install(release), life.install(release)):
            assert late.code == 2 and "ERR_BUSY" in late.err
        first.send_signal(signal.SIGCONT)
        _out, error = first.communicate(timeout=60)
    assert first.returncode == 0, error
    assert life.version() == "0.1.0"


def test_a_command_that_waited_too_long_does_not_work_on_a_new_installation(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    """An uninstall stands still before it takes the lock. Meanwhile the program is removed and
    installed again, so the lock that it takes then is a file that is gone."""
    other = Life.begin(tmp_path / "other")
    assert life.install(release).code == 0 and other.install(release).code == 0
    steps = steps_of(other, INSTALLER, "uninstall", "--place", other.place)
    lock = next(n for n, step in enumerate(steps) if "flock" in step)
    with stopped(life, INSTALLER, lock, "uninstall", "--place", life.place) as late:
        assert life.uninstall().code == 0
        assert life.install(release).code == 0
        late.send_signal(signal.SIGCONT)
        _out, error = late.communicate(timeout=60)
    assert late.returncode == 2 and "ERR_BUSY" in error
    assert life.version() == "0.1.0"


# --- the programs of the person -------------------------------------------------------------------


def test_the_venv_names_its_python_and_takes_no_system_packages(
    life: Life, release: Archive
) -> None:
    assert life.install(release).code == 0
    config = (life.place / "current" / ".venv" / "pyvenv.cfg").read_text(encoding="utf-8")
    assert "include-system-site-packages = false" in config
    assert "version = 3.12." in config
    python, _version = find_python(os.environ["PATH"])
    assert f"home = {python.parent}" in config


def test_a_python_of_another_work_is_not_the_one_of_the_program(tmp_path: Path) -> None:
    system = shutil.which("python3.12")
    assert system is not None
    environment = tmp_path / "their work"
    subprocess.run([system, "-m", "venv", "--without-pip", str(environment)], check=True)
    python, _version = find_python(f"{environment}/bin:{os.environ['PATH']}")
    assert environment not in python.parents
    shutil.rmtree(environment)
    assert subprocess.run([python, "-c", ""], check=False).returncode == 0


def test_a_node_that_only_chooses_another_one_is_not_kept(tmp_path: Path) -> None:
    real = shutil.which("node")
    assert real is not None
    # stands in: the small program of a version manager, which starts the Node that a shell chose.
    shim = tmp_path / "node"
    shim.write_text(f'#!/bin/sh\nexec {shlex.quote(real)} "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    found = find_node(f"{tmp_path}:{os.environ['PATH']}")
    assert found != shim and found.samefile(real)


def test_a_python_for_another_machine_is_refused() -> None:
    with pytest.raises(Refused) as caught:
        find_python(os.environ["PATH"], "x86_64")
    assert caught.value.code == "ERR_RUNTIME" and "x86_64" in caught.value.message


def test_workspace_links_point_at_the_package_beside_them(tmp_path: Path) -> None:
    folder = tmp_path / "versions" / "0.1.0"
    source = folder / "packages" / "cli" / "src"
    source.mkdir(parents=True)
    (source / "bin.ts").write_text("export {};\n", encoding="utf-8")
    assert link_workspaces(folder, {"@harness/cli": "packages/cli"}) == 1
    link = folder / "node_modules" / "@harness" / "cli"
    assert link.is_symlink()
    assert (link / "src" / "bin.ts").read_text(encoding="utf-8") == "export {};\n"


# --- uninstall ------------------------------------------------------------------------------------


def test_uninstall_keeps_the_data_and_says_where_it_is(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    life.open_home()
    data = {name: what for name, what in life.files().items() if str(life.app_home) in name}
    done = life.uninstall()
    assert done.code == 0, done.err
    assert str(life.app_home) in done.out and "kept" in done.out
    assert not life.place.exists()
    left = {name: what for name, what in life.files().items() if str(life.app_home) in name}
    assert left == data


def test_a_folder_without_an_installation_loses_nothing(life: Life) -> None:
    (life.place / "versions" / "chapter 1").mkdir(parents=True)
    (life.place / "versions" / "chapter 1" / "text").write_text("mine\n", encoding="utf-8")
    (life.place / "state").mkdir()
    (life.place / "state" / "notes").write_text("mine too\n", encoding="utf-8")
    before = life.files()
    done = life.uninstall()
    assert done.code == 2 and "ERR_NOT_INSTALLED" in done.err
    assert life.files() == before


def test_what_the_person_put_beside_the_program_stays(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    mine = [
        life.place / "my notes.txt",
        life.place / "state" / "ledger.sqlite",
        life.place / "versions" / "old copy" / "photo.jpg",
    ]
    for path in mine:
        path.parent.mkdir(exist_ok=True)
        path.write_text(f"{path.name}\n", encoding="utf-8")
    done = life.uninstall()
    assert done.code == 0, done.err
    assert [path.read_text(encoding="utf-8") for path in mine] == [f"{p.name}\n" for p in mine]
    assert not (life.place / "versions" / "0.1.0").exists()
    assert "my notes.txt" in done.out and "old copy" in done.out


def test_a_running_kernel_stops_the_uninstall(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    life.open_home()
    with running_kernel(life):
        done = life.uninstall("--app-home", life.app_home)
        assert done.code == 2 and "ERR_KERNEL_RUNNING" in done.err
        assert life.version() == "0.1.0"
    assert life.uninstall().code == 0


def test_removing_the_data_needs_a_list_and_a_yes(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    life.open_home()
    words = ("--app-home", life.app_home, "--remove-data")
    before = life.files()
    asked = life.uninstall(*words)
    assert asked.code == 3 and str(life.app_home) in asked.err and "state" in asked.err
    assert life.files() == before
    done = life.uninstall(*words, "--yes")
    assert done.code == 0, done.err
    assert not life.app_home.exists() and not life.place.exists()


def test_the_data_can_be_removed_after_the_program(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    life.open_home()
    assert life.uninstall().code == 0 and life.app_home.is_dir()
    words = ("--app-home", life.app_home, "--remove-data")
    asked = life.uninstall(*words)
    assert asked.code == 3 and str(life.app_home) in asked.err and life.app_home.is_dir()
    done = life.uninstall(*words, "--yes")
    assert done.code == 0, done.err
    assert str(life.app_home) in done.out and not life.app_home.exists()
    # Nothing is there any more, and the folder of the program was not made for it.
    assert life.uninstall(*words, "--yes").code == 2 and not life.place.exists()


def test_the_removal_leaves_what_the_program_did_not_make(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    life.open_home()
    (life.app_home / "my photos").mkdir()
    (life.app_home / "my photos" / "one.jpg").write_text("a photo\n", encoding="utf-8")
    words = ("--app-home", life.app_home, "--remove-data")
    assert "my photos" in life.uninstall(*words).err
    done = life.uninstall(*words, "--yes")
    assert done.code == 0, done.err
    assert "my photos" in done.out
    assert [path.name for path in life.app_home.iterdir()] == ["my photos"]
    assert (life.app_home / "my photos" / "one.jpg").is_file()


def test_keys_in_the_keychain_are_named_before_the_yes(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    home_of_ours(life.app_home)
    (life.app_home / "secrets").mkdir()
    names = {"names": ["a-provider"]}
    (life.app_home / "secrets" / "names.json").write_text(json.dumps(names), encoding="utf-8")
    asked = life.uninstall("--app-home", life.app_home, "--remove-data")
    assert asked.code == 3 and "keychain" in asked.err and "a-provider" in asked.err


def test_a_folder_that_is_not_our_home_is_never_removed(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    assert life.install(release).code == 0
    stranger = tmp_path / "stranger"
    # A ledger of that name alone is no proof: other programs have a `state` folder too.
    (stranger / "state").mkdir(parents=True)
    (stranger / "state" / "ledger.sqlite").write_text("keep me\n", encoding="utf-8")
    done = life.uninstall("--app-home", stranger, "--remove-data", "--yes")
    assert done.code == 2 and "ERR_NOT_HOME" in done.err
    assert (stranger / "state" / "ledger.sqlite").read_text(encoding="utf-8") == "keep me\n"
    assert life.version() == "0.1.0"


def test_a_removal_that_was_cut_off_after_the_data_says_how_it_goes_on(
    life: Life, release: Archive
) -> None:
    """The home is gone and the program is there, so the same command has nothing to look at. It
    does not guess: with a slip in the name the data of the person would stay without a word."""
    assert life.install(release).code == 0
    assert not life.app_home.exists()
    again = life.uninstall("--app-home", life.app_home, "--remove-data", "--yes")
    assert again.code == 2 and "without --remove-data" in again.err and life.version() == "0.1.0"
    assert life.uninstall("--app-home", life.app_home).code == 0
    assert not life.place.exists()


def test_the_persons_home_and_a_folder_above_it_are_never_removed(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    assert life.install(release).code == 0
    home_of_ours(life.person)
    # The same folder under a name in other letters, as this file system takes it.
    capitals = life.person.with_name(life.person.name.upper())
    home_of_ours(tmp_path / "above")
    inside = Life(tmp_path / "above" / "person", life.place, life.app_home, life.temporary)
    inside.person.mkdir()
    for who, folder in ((life, life.person), (life, capitals), (inside, tmp_path / "above")):
        done = who.uninstall("--app-home", folder, "--remove-data", "--yes")
        assert done.code == 2 and "ERR_NOT_HOME" in done.err, folder
        assert (folder / "state" / "ledger.sqlite").is_file()


def test_a_link_is_never_followed_for_removal(life: Life, release: Archive, tmp_path: Path) -> None:
    assert life.install(release).code == 0
    real = home_of_ours(tmp_path / "real")
    link = tmp_path / "link"
    link.symlink_to(real)
    done = life.uninstall("--app-home", link, "--remove-data", "--yes")
    assert done.code == 2 and "ERR_NOT_HOME" in done.err
    assert (real / "state" / "ledger.sqlite").is_file()


def test_the_place_of_the_program_is_never_the_home(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    home_of_ours(life.place / "data")
    for folder in (life.place, life.place / "data", life.place.parent):
        done = life.uninstall("--app-home", folder, "--remove-data", "--yes")
        assert done.code == 2 and "ERR_NOT_HOME" in done.err, folder
    assert (life.place / "data" / "state" / "ledger.sqlite").is_file()
    assert life.version() == "0.1.0"


def test_the_program_can_lie_in_its_home_where_the_desktop_app_looks(
    life: Life, release: Archive
) -> None:
    """`apps/desktop/core/src/program.rs` asks for `$APP_HOME/program`. The install makes the home
    then, and the kernel takes no home that others can write to."""
    life.place = life.app_home / "program"
    # A computer that shares each new file with its group, as some are set up.
    words = ("install", "--archive", release[0], "--sums", release[1], "--place", life.place)
    command = shlex.join(map(str, (sys.executable, INSTALLER, *words)))
    shell = ["/bin/sh", "-c", f"umask 002 && exec {command}"]
    subprocess.run(shell, check=True, env=life.environment, cwd=life.person)
    life.open_home()
    data = ("--app-home", life.app_home, "--remove-data")
    asked = life.uninstall(*data)
    assert asked.code == 3 and "state" in asked.err, asked.err
    # It is not a thing of somebody else, and it goes with the program and not with the data.
    assert "program" not in asked.err.replace("not made by this program", ""), asked.err
    (life.app_home / "my photo.jpg").write_text("mine\n", encoding="utf-8")
    done = life.uninstall(*data, "--yes")
    assert done.code == 0, done.err
    assert [path.name for path in life.app_home.iterdir()] == ["my photo.jpg"]


def test_a_home_with_nothing_but_the_program_goes_with_both(life: Life, release: Archive) -> None:
    life.place = life.app_home / "program"
    assert life.install(release).code == 0
    life.open_home()
    kept = life.uninstall()
    assert kept.code == 0 and str(life.app_home) in kept.out, kept.err
    assert life.ledger.is_file() and not life.place.exists()
    assert life.install(release).code == 0
    done = life.uninstall("--app-home", life.app_home, "--remove-data", "--yes")
    assert done.code == 0, done.err
    assert not life.app_home.exists()


def test_a_kernel_cannot_start_while_its_home_is_removed(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    assert life.install(release).code == 0
    life.open_home()
    other = Life.begin(tmp_path / "other")
    assert other.install(release).code == 0
    other.open_home()
    tail = ("--remove-data", "--yes")
    steps = steps_of(
        other, INSTALLER, "uninstall", "--place", other.place, "--app-home", other.app_home, *tail
    )
    removal = next(n for n, step in enumerate(steps) if "_remove" in step and "home." in step)
    words = ("uninstall", "--place", life.place, "--app-home", life.app_home, *tail)
    with stopped(life, INSTALLER, removal, *words):
        lock = life.app_home / "run" / "kernel.lock"
        with lock.open("rb") as handle, pytest.raises(BlockingIOError):
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_a_kernel_cannot_start_while_its_program_is_removed(
    life: Life, release: Archive, tmp_path: Path
) -> None:
    """The data stays, and a kernel that began now would work on it with half a program."""
    other = Life.begin(tmp_path / "other")
    for one in (life, other):
        assert one.install(release).code == 0
        one.open_home()
    steps = steps_of(other, INSTALLER, "uninstall", "--place", other.place)
    # The first step of the removal takes the link away. Until then the kernel can be started.
    removal = next(n for n, step in enumerate(steps) if "place.point" in step)
    with stopped(life, INSTALLER, removal, "uninstall", "--place", life.place) as held:
        kernel = subprocess.run(
            life.kernel("--stop-when-stdin-closes"),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60, check=False,
        )  # fmt: skip
        assert kernel.returncode != 0, "it has opened the home"
        held.send_signal(signal.SIGCONT)
        _out, error = held.communicate(timeout=60)
    assert held.returncode == 0, error
    assert life.ledger.is_file() and not life.place.exists()


def test_the_list_counts_the_files_and_does_not_name_each_one(life: Life, release: Archive) -> None:
    assert life.install(release).code == 0
    home_of_ours(life.app_home)
    (life.app_home / "store").mkdir()
    for number in range(3000):
        (life.app_home / "store" / f"blob-{number:05d}.bin").write_bytes(b"x")
    asked = life.uninstall("--app-home", life.app_home, "--remove-data")
    assert asked.code == 3, asked.err
    # The lock of the kernel is there too: the removal holds it while it counts.
    assert "3003 files" in asked.err
    assert len(asked.err.splitlines()) < 12
