"""Install, uninstall and the command line of both (plan §16.6, card M8.1).

`install` writes only below its folder: a version folder, the `current` link, a receipt and the
links of Node and Python. It never sudo, never a global folder and never a shell profile. It prints
the line for the PATH and leaves it to the person.

    python3.12 installer.py install --archive A --sums S --place FOLDER
    python3.12 installer.py uninstall --place FOLDER [--app-home FOLDER [--remove-data --yes]]
"""

# ruff: noqa: E402
from __future__ import annotations

import sys

# The files of a release lie in a folder of the person. Python would leave a `__pycache__` there,
# beside the files that have a sum, so it is told not to before it loads the first of them.
sys.dont_write_bytecode = True

import argparse
import contextlib
import datetime
import json
import os
import platform as machine_info
import re
import shutil
import stat
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import needs  # noqa: F401 - before the others: it stops an older Python in words
from archive import Entry, Release, entries, extract, private_copy, release_facts
from contents import Refused, manifest
from durable import flush, flush_tree, read_json, remove, write_json
from home import (
    PROGRAM,
    check_removable,
    default_home,
    hold,
    hold_if_used,
    is_same,
    kept_keys,
    kernel_running,
    kernel_runs,
    leave_no_empty_home,
    listing,
    remove_home,
)
from journal import clear_left, read_journal
from place import (
    CURRENT,
    JOURNAL,
    LOCK,
    PREVIOUS,
    RECEIPT,
    VERSIONS,
    held,
    is_installation,
    leave_no_empty_folder,
    new_staging,
    point,
    strangers,
    sweep,
    target_of,
)

# Room that is kept free beside what is written.
RESERVE = 64 << 20


@dataclass(frozen=True)
class Installed:
    version: str
    root: Path
    current: Path
    path_line: str


@dataclass(frozen=True)
class Runtimes:
    """The Node and the Python that the program starts, by the paths that will stay."""

    node: Path
    python: Path
    python_home: Path
    python_version: str


# The platforms of the releases, by what the computer says of itself.
PLATFORMS = {("Darwin", "arm64"): "macos-arm64"}


def here_platform(system: str, machine: str) -> str:
    return PLATFORMS.get((system, machine), f"{system}-{machine}".lower())


def check_platform(release_platform: str, here: tuple[str, str] | None = None) -> None:
    """Compiled libraries run on one kind of machine only: another machine is refused before the
    first write, with the reason."""
    found = here_platform(*(here or (machine_info.system(), machine_info.machine())))
    if found != release_platform:
        raise Refused(
            "ERR_PLATFORM",
            f"this release is for {release_platform}, this computer is {found}: "
            "nothing was written",
        )


def _version_tuple(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.strip().split(".")[:3] if part.isdigit())


def _said(command: list[str]) -> list[str]:
    """What a program prints about itself, line by line. Nothing when it does not start."""
    try:
        done = subprocess.run(command, capture_output=True, text=True, check=False, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return []
    return done.stdout.splitlines() if done.returncode == 0 else []


def _lasting(found: str, real: str) -> Path:
    """The path of the program that stays the right one. A link of a package manager outlives the
    next update, so it is kept. A small program that only chooses another one (a shim) needs the
    environment of a shell, which the kernel does not give, so the chosen program is taken."""
    path = Path(found).absolute()
    return path if path.samefile(real) else Path(real)


def find_node(path: str | None) -> Path:
    """The first Node on the path that is new enough; a Refused with the next step otherwise."""
    minimum = manifest()["compat"]["node_min"]
    found = shutil.which("node", path=path)
    if found is None:
        raise Refused(
            "ERR_RUNTIME", f"Node {minimum} or newer is missing: install it, then run again"
        )
    said = _said([found, "-p", "process.versions.node + '\\n' + process.execPath"])
    if len(said) != 2 or _version_tuple(said[0]) < _version_tuple(minimum):
        version = said[0] if said else "one that does not start"
        raise Refused("ERR_RUNTIME", f"Node {minimum} or newer is needed, {found} is {version}")
    return _lasting(found, said[1])


ABOUT_PYTHON = (
    "import platform, sys; "
    "print('%d.%d.%d' % sys.version_info[:3]); "
    "print(platform.machine()); "
    "print(sys._base_executable); "
    "print('' if sys.prefix == sys.base_prefix else sys.prefix)"
)


def find_python(path: str | None, machine: str | None = None) -> tuple[Path, str]:
    """Python 3.12 on the path and its version; a Refused with the next step otherwise."""
    wanted = manifest()["compat"]["python"]
    found = shutil.which(f"python{wanted}", path=path)
    if found is None:
        raise Refused("ERR_RUNTIME", f"Python {wanted} is missing: install it, then run again")
    said = _said([found, "-I", "-c", ABOUT_PYTHON])
    if len(said) < 3 or not said[0].startswith(f"{wanted}."):
        version = said[0] if said else "one that does not start"
        raise Refused("ERR_RUNTIME", f"Python {wanted} is needed, {found} is {version}")
    version, runs_as, base = said[:3]
    if machine is not None and runs_as != machine:
        raise Refused(
            "ERR_RUNTIME",
            f"the libraries of this release are for {machine}, and {found} runs as {runs_as}: "
            f"install a Python {wanted} for {machine}, then run again",
        )
    if len(said) > 3 and said[3]:
        # A virtual environment belongs to another work and can go. Its settings name its Python.
        found = str(_behind(Path(said[3]), base, f"python{wanted}"))
    return _lasting(found, base), version


def _behind(environment: Path, base: str, name: str) -> Path:
    for line in (environment / "pyvenv.cfg").read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("=")
        python = Path(value.strip()) / name
        if key.strip() == "home" and python.is_file():
            return python
    return Path(base)


def find_runtimes(path: str | None) -> Runtimes:
    machine = machine_info.machine() if machine_info.system() == "Darwin" else None
    node = find_node(path)
    python, version = find_python(path, machine)
    return Runtimes(node, python, python.parent, version)


PACKAGE = re.compile(r"@harness/[a-z0-9][a-z0-9._-]*")
PLACE_OF_PACKAGE = re.compile(r"(?:packages|vendor)/[A-Za-z0-9][A-Za-z0-9._-]*")


def link_workspaces(folder: Path, mapping: object) -> int:
    """Makes `node_modules/@harness/<name>` in the version folder point at the package beside it.
    The links are made here, after the check: the archive carries no link, and what it says about
    them is checked whole before the first one is made."""
    if not isinstance(mapping, dict):
        raise Refused("ERR_UNSAFE", "workspaces.json does not say which packages there are")
    for name, where in mapping.items():
        if not isinstance(where, str) or not PACKAGE.fullmatch(name):
            raise Refused("ERR_UNSAFE", f"{name!r} is not a package of the program: {where!r}")
        if not PLACE_OF_PACKAGE.fullmatch(where):
            raise Refused("ERR_UNSAFE", f"{name} points outside the packages: {where!r}")
        if not (folder / where).is_dir():
            raise Refused("ERR_UNSAFE", f"the package {where} of {name} is not in the archive")
        if os.path.lexists(folder / "node_modules" / name):
            raise Refused("ERR_UNSAFE", f"the archive has a {name} of its own")
    for name, where in sorted(mapping.items()):
        link = folder / "node_modules" / name
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(Path("..") / ".." / where)
    return len(mapping)


def _read_mapping(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, RecursionError) as error:
        raise Refused("ERR_UNSAFE", "workspaces.json does not read") from error


def unpack_version(archive: Path, folder: Path, staging: Path, runtimes: Runtimes) -> None:
    """Writes one version folder: the checked files, the Node and Python links, and the `pyvenv.cfg`
    beside `bin/`, which makes the Python of the links see the libraries of the program and no
    other ones. The folder has its name when all of it is on the drive."""
    staging.parent.mkdir(exist_ok=True)
    try:
        extract(archive, staging)
        workspaces = staging / "workspaces.json"
        if workspaces.is_file():
            link_workspaces(staging, _read_mapping(workspaces))
        venv = staging / ".venv"
        (venv / "bin").mkdir(parents=True)
        (venv / "bin" / "python").symlink_to(runtimes.python)
        (venv / "bin" / "node").symlink_to(runtimes.node)
        (venv / "pyvenv.cfg").write_text(
            f"home = {runtimes.python_home}\n"
            "include-system-site-packages = false\n"
            f"version = {runtimes.python_version}\n",
            encoding="utf-8",
        )
        flush_tree(staging)
        if folder.exists():
            # Nobody runs it: an install that was cut off has left it, or a rollback.
            shutil.rmtree(folder)
        staging.rename(folder)
        flush(folder.parent)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def check_room(folder: Path, found: list[Entry]) -> None:
    """The room for the unpacked program, where it will lie. Each file takes whole blocks."""
    needed = sum(entry.size + 4096 for entry in found) + RESERVE
    there = next(path for path in (folder, *folder.parents) if path.is_dir())
    free = shutil.disk_usage(there).free
    if free < needed:
        raise Refused("ERR_NO_SPACE", f"{needed} bytes are needed at {there}, {free} are free")


def _path_line(current: Path) -> str:
    folder = re.sub(r'(["$`\\])', r"\\\1", f"{current}/bin")
    return f'export PATH="{folder}:$PATH"'


def stamp() -> str:
    return datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _check_place(place: Path) -> None:
    if ":" in str(place) or "\n" in str(place):
        raise Refused("ERR_PLACE", f"{place} cannot stand in a PATH: choose a folder without `:`")
    if (place / JOURNAL).is_file():
        raise Refused("ERR_JOURNAL", f"an upgrade or a rollback is unfinished in {place}")
    version = target_of(place, CURRENT)
    if version is not None:
        raise Refused("ERR_ALREADY", f"{version} is installed in {place}: use upgrade to change it")
    others = strangers(place)
    if others or (place.exists() and not place.is_dir()):
        named = ", ".join(others[:5]) or "it is a file"
        raise Refused("ERR_PLACE", f"{place} holds other things ({named}): choose an empty folder")
    if place.exists():
        _check_is_mine(place)
    _check_above(place)


def _check_above(place: Path) -> None:
    """Whoever can write into a folder above it can put another folder in its place. Where only the
    owner of a thing may move it, as in `/tmp`, nobody else can. What a group may do is the choice
    of this computer: the folders of Homebrew belong to its administrators."""
    for above in place.parents:
        if not above.exists():
            continue
        mode = above.stat().st_mode
        if mode & stat.S_IWOTH and not mode & stat.S_ISVTX:
            why = f"everybody can write into {above}, which holds {place}"
            fix = "choose another folder, or take that right away with chmod o-w"
            raise Refused("ERR_PLACE", f"{why}: {fix}")


def _check_is_mine(place: Path) -> None:
    """Whoever can write into the folder can put another program behind the name of this one."""
    there = place.stat()
    if there.st_uid != os.getuid():
        raise Refused("ERR_PLACE", f"{place} belongs to somebody else: choose a folder of your own")
    if there.st_mode & 0o022:
        why = f"others can write into {place}: choose another folder, or take that right away with"
        raise Refused("ERR_PLACE", f"{why} chmod go-w")


def install(
    archive: Path,
    sums: Path,
    place: Path,
    path: str | None,
    here: tuple[str, str] | None = None,
) -> Installed:
    """Installs from a private copy of the archive: the sum and every read are of that copy. The
    platform is checked before anything is written."""
    place = place.resolve()
    with private_copy(archive, sums) as (copy, digest):
        found = entries(copy)
        release = release_facts(copy)
        check_platform(release.platform, here)
        runtimes = find_runtimes(path)
        _check_place(place)
        check_room(place, found)
        # It can be the home of the data, and the kernel takes none that others can write to.
        place.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with held(place):
            try:
                # Once more, now that nobody else works here.
                _check_place(place)
                _install(copy, place, release, digest, runtimes)
            except BaseException:
                _leave_as_it_was(place)
                raise
    root = place / VERSIONS / release.version
    return Installed(release.version, root, place / CURRENT, _path_line(place / CURRENT))


def _install(copy: Path, place: Path, release: Release, digest: str, runtimes: Runtimes) -> None:
    """The link is the last step: before it nothing is installed, and the next try begins anew."""
    sweep(place)
    unpack_version(copy, place / VERSIONS / release.version, new_staging(place), runtimes)
    receipt = {"version": release.version, "archive_sha256": digest, "installed_utc": stamp()}
    write_json(place / RECEIPT, receipt)
    point(place, CURRENT, release.version)


def _leave_as_it_was(place: Path) -> None:
    if target_of(place, CURRENT) is None and not (place / JOURNAL).exists():
        (place / LOCK).unlink(missing_ok=True)
        leave_no_empty_folder(place)


@dataclass(frozen=True)
class Removed:
    removed: list[str]
    stays: list[str]
    home: Path | None


def home_of(place: Path, given: Path | None, environ: Mapping[str, str]) -> Path:
    """The home that the installed program uses, unless the person names another one."""
    if given is not None:
        return given
    version = target_of(place, CURRENT)
    if version is None:
        raise Refused("ERR_ARGS", "name the folder of the data with --app-home")
    home_dir = read_json(place / VERSIONS / version / "release.json").get("home_dir")
    if not isinstance(home_dir, str) or not re.fullmatch(r"\.?[A-Za-z0-9_-]+", home_dir):
        raise Refused("ERR_ARGS", "name the folder of the data with --app-home")
    return default_home(home_dir, environ)


def uninstall(place: Path, app_home: Path | None, remove_data: bool, confirmed: bool) -> Removed:
    """Removes the program. The data of the person stays, unless it is named and confirmed."""
    place = place.resolve()
    if app_home is not None and app_home.is_dir() and kernel_running(app_home):
        raise Refused("ERR_KERNEL_RUNNING", kernel_runs(app_home))
    if not is_installation(place):
        # Whoever removed the program first can still remove the data that it had kept.
        if remove_data and app_home is not None and app_home.is_dir():
            real = check_removable(app_home, place)
            with hold(real):
                return Removed([str(real)], _remove_data(real, place, confirmed), app_home)
        raise Refused("ERR_NOT_INSTALLED", f"no installation in {place}: nothing was removed")
    removed: list[str] = []
    stays: list[str] = []
    with held(place):
        if remove_data and app_home is not None:
            real = check_removable(app_home, place)
            with hold(real):
                stays += _remove_data(real, place, confirmed)
            removed.append(str(real))
        # No kernel begins with half a program: a home that stays is locked until it is gone.
        with hold_if_used(app_home) or contextlib.nullcontext():
            removed += _remove_program(place)
        # Inside of the lock, or it could be the one of an install that has begun meanwhile.
        (place / LOCK).unlink(missing_ok=True)
        leave_no_empty_folder(place)
    if place.name == PROGRAM and app_home is not None and is_same(place.parent, app_home):
        leave_no_empty_home(place.parent)
    stays += [str(place / name) for name in strangers(place)]
    return Removed(removed, stays, app_home)


def _remove_data(real: Path, place: Path, confirmed: bool) -> list[str]:
    """After the yes. The caller holds the lock of the home. Returns what stays in it."""
    if not confirmed:
        raise Refused("ERR_CONFIRM", _before_the_yes(real, place))
    return [str(real / name) for name in remove_home(real, place)]


def _before_the_yes(real: Path, place: Path) -> str:
    text = f"these data of the person would be removed from {real}: {listing(real, place).text()}\n"
    keys = kept_keys(real)
    if keys:
        text += (
            f"{len(keys)} keys lie in the keychain of this computer, and only the program can take "
            f"them out: first `key delete NAME` for {', '.join(keys)}\n"
        )
    return text + "run again with --yes to remove them"


def _remove_program(place: Path) -> list[str]:
    """The link first, so that nobody starts half a program, and the receipt last, so that a removal
    that was cut off can be done again."""
    journal = read_journal(place)
    if journal is not None:
        clear_left(journal)
    removed = []
    for link in (CURRENT, PREVIOUS):
        if (place / link).is_symlink():
            point(place, link, None)
            removed.append(str(place / link))
    sweep(place)
    for folder in sorted((place / VERSIONS).glob("*")):
        if f"{VERSIONS}/{folder.name}" not in strangers(place) and folder.is_dir():
            shutil.rmtree(folder)
            removed.append(str(folder))
    for name in (JOURNAL, RECEIPT):
        if (place / name).exists():
            remove(place / name)
            removed.append(str(place / name))
    return removed


def say(error: Refused, code: int = 2) -> int:
    sys.stderr.write(f"{error}\n")
    return code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="installer.py")
    commands = parser.add_subparsers(dest="command", required=True)
    install_cmd = commands.add_parser("install", help="install a release into a folder")
    install_cmd.add_argument("--archive", type=Path, required=True)
    install_cmd.add_argument("--sums", type=Path, required=True, help="the file SHA256SUMS")
    install_cmd.add_argument("--place", type=Path, required=True, help="a new or empty folder")
    uninstall_cmd = commands.add_parser("uninstall", help="remove the program and keep the data")
    uninstall_cmd.add_argument("--place", type=Path, required=True)
    uninstall_cmd.add_argument("--app-home", type=Path, help="the folder of your data")
    uninstall_cmd.add_argument("--remove-data", action="store_true", help="remove your data too")
    uninstall_cmd.add_argument("--yes", action="store_true")
    args = parser.parse_args(argv)
    # Nobody else may change what is written here, also when the shell would allow it.
    os.umask(os.umask(0o077) | 0o022)
    try:
        if args.command == "install":
            done = install(args.archive, args.sums, args.place, os.environ.get("PATH"))
            print(f"installed {done.version} in {done.root}")
            print("add this line to your shell profile yourself, nothing was changed for you:")
            print(done.path_line)
            print("nothing else was changed")
            return 0
        return _uninstall_command(args)
    except Refused as error:
        return say(error, 3 if error.code == "ERR_CONFIRM" else 2)
    except (OSError, shutil.Error) as error:
        return say(Refused("ERR_DISK", str(error)))


def _uninstall_command(args: argparse.Namespace) -> int:
    if args.remove_data and args.app_home is None:
        raise Refused("ERR_ARGS", "--remove-data needs --app-home: name the folder yourself")
    place = args.place.resolve()
    try:
        home: Path | None = home_of(place, args.app_home, os.environ)
    except Refused:
        home = None
    done = uninstall(place, home, args.remove_data, confirmed=args.yes)
    for item in done.removed:
        print(f"removed {item}")
    for item in done.stays:
        print(f"kept, because it is not of this program: {item}")
    if not args.remove_data:
        if done.home is not None and done.home.is_dir():
            print(f"your data was kept, it is in {done.home}")
        else:
            print("no data of yours was touched")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
