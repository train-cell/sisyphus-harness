"""Install, uninstall and the command line of both (plan §16.6, card M8.1).

`install` writes only below its folder: a version folder, the `current` link, a receipt and the
links of Node and Python. It never sudo, never a global folder and never a shell profile. It prints
the line for the PATH and leaves it to the person.

    python3.12 installer.py install --archive A --sums S --place FOLDER
    python3.12 installer.py uninstall --place FOLDER [--app-home FOLDER [--remove-data --yes]]
"""

from __future__ import annotations

import argparse
import datetime
import json
import platform as machine_info
import shutil
import subprocess
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

from archive import entries, extract, private_copy, read_member, release_version
from contents import Refused, manifest
from home import check_removable, listing


@dataclass(frozen=True)
class Installed:
    version: str
    root: Path
    current: Path
    path_line: str


# The platforms of the releases, by what the computer says of itself.
PLATFORMS = {("Darwin", "arm64"): "macos-arm64"}


def here_platform(system: str, machine: str) -> str:
    return PLATFORMS.get((system, machine), f"{system}-{machine}".lower())


def check_platform(release_platform: str | None, here: tuple[str, str] | None = None) -> None:
    """Compiled libraries run on one kind of machine only: another machine is refused before the
    first write, with the reason."""
    if not release_platform:
        raise Refused("ERR_PLATFORM", "the release does not say for which machine it is made")
    found = here_platform(*(here or (machine_info.system(), machine_info.machine())))
    if found != release_platform:
        raise Refused(
            "ERR_PLATFORM",
            f"this release is for {release_platform}, this computer is {found}: "
            "nothing was written",
        )


def version_of(python: Path) -> str:
    done = subprocess.run(
        [str(python), "-c", "import sys; print('%d.%d.%d' % sys.version_info[:3])"],
        capture_output=True,
        text=True,
        check=False,
    )
    return done.stdout.strip() or "unknown"


def _version_tuple(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.strip().split(".")[:3] if part.isdigit())


def find_node(path: str | None) -> Path:
    """The first Node on the path that is new enough; a Refused with the next step otherwise."""
    minimum = manifest()["compat"]["node_min"]
    found = shutil.which("node", path=path)
    if found is None:
        raise Refused(
            "ERR_RUNTIME", f"Node {minimum} or newer is missing: install it, then run again"
        )
    done = subprocess.run(
        [found, "-p", "process.versions.node"], capture_output=True, text=True, check=False
    )
    version = done.stdout.strip()
    if done.returncode != 0 or _version_tuple(version) < _version_tuple(minimum):
        raise Refused(
            "ERR_RUNTIME", f"Node {minimum} or newer is needed, found {version or 'none'}"
        )
    return Path(found)


def find_python(path: str | None) -> Path:
    """Python 3.12 on the path; a Refused with the next step otherwise."""
    wanted = manifest()["compat"]["python"]
    found = shutil.which(f"python{wanted}", path=path)
    if found is None:
        raise Refused("ERR_RUNTIME", f"Python {wanted} is missing: install it, then run again")
    done = subprocess.run(
        [found, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
        capture_output=True,
        text=True,
        check=False,
    )
    if done.stdout.strip() != wanted:
        raise Refused(
            "ERR_RUNTIME", f"Python {wanted} is needed, {found} says {done.stdout.strip()}"
        )
    return Path(found)


def _receipt(place: Path, version: str, digest: str) -> None:
    state = place / "state"
    state.mkdir(exist_ok=True)
    stamp = datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    receipt = {"version": version, "archive_sha256": digest, "installed_utc": stamp}
    (state / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")


def link_current(place: Path, version: str) -> Path:
    """Points `current` at the version folder with one rename: no reader sees half a switch."""
    temporary = place / f".current-{uuid.uuid4().hex}"
    temporary.symlink_to(Path("versions") / version)
    temporary.replace(place / "current")
    return place / "current"


def link_workspaces(folder: Path, mapping: dict[str, str]) -> int:
    """Makes `node_modules/@harness/<name>` in the version folder point at the package beside it.
    The links are made here, after the check: the archive carries no link."""
    linked = 0
    for name, where in sorted(mapping.items()):
        parts = Path(where).parts
        known = bool(parts) and parts[0] in ("packages", "vendor")
        if not name.startswith("@harness/") or len(parts) != 2 or not known:
            raise Refused("ERR_UNSAFE", f"{name} is not a package of the program: {where}")
        if ".." in parts or Path(where).is_absolute():
            raise Refused("ERR_UNSAFE", f"{name} points outside the program: {where}")
        if not (folder / where).is_dir():
            raise Refused("ERR_UNSAFE", f"the package {where} of {name} is not in the archive")
        link = folder / "node_modules" / name
        link.parent.mkdir(parents=True, exist_ok=True)
        back = Path(*([".."] * len(link.parent.relative_to(folder).parts)))
        link.symlink_to(back / where)
        linked += 1
    return linked


def unpack_version(archive: Path, folder: Path, node: Path, python: Path) -> None:
    """Writes one version folder: the checked files, the Node and Python links, and the `pyvenv.cfg`
    beside `bin/`, which makes the Python of the links see the libraries of the program and no
    other ones."""
    staging = folder.parent / f".staging-{uuid.uuid4().hex}"
    try:
        extract(archive, staging)
        workspaces = staging / "workspaces.json"
        if workspaces.is_file():
            link_workspaces(staging, json.loads(workspaces.read_text(encoding="utf-8")))
        venv = staging / ".venv"
        (venv / "bin").mkdir(parents=True)
        (venv / "bin" / "python").symlink_to(python)
        (venv / "bin" / "node").symlink_to(node)
        (venv / "pyvenv.cfg").write_text(
            f"home = {python.parent}\n"
            "include-system-site-packages = false\n"
            f"version = {version_of(python)}\n",
            encoding="utf-8",
        )
        staging.rename(folder)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def install(
    archive: Path,
    sums: Path,
    place: Path,
    path: str | None,
    here: tuple[str, str] | None = None,
) -> Installed:
    """Installs from a private copy of the archive: the sum and every read are of that copy. The
    platform is checked before anything is written."""
    with private_copy(archive, sums) as (copy, digest):
        entries(copy)
        version = release_version(copy)
        check_platform(json.loads(read_member(copy, "release.json")).get("platform"), here)
        node = find_node(path)
        python = find_python(path)
        if (place / "current").exists() or (place / "versions" / version).exists():
            raise Refused(
                "ERR_ALREADY", f"{version} is installed in {place}: use upgrade to change it"
            )
        place.mkdir(parents=True, exist_ok=True)
        (place / "versions").mkdir(exist_ok=True)
        unpack_version(copy, place / "versions" / version, node, python)
        current = link_current(place, version)
        _receipt(place, version, digest)
    return Installed(
        version, place / "versions" / version, current, f'export PATH="{current}/bin:$PATH"'
    )


def uninstall(place: Path, app_home: Path | None, remove_data: bool, confirmed: bool) -> list[str]:
    """Removes the program. The data of the person stays, unless it is named and confirmed."""
    removed = [
        str(place / name) for name in ("versions", "current", "state") if (place / name).exists()
    ]
    if remove_data and app_home is not None:
        real = check_removable(app_home, place)
        if not confirmed:
            raise Refused(
                "ERR_CONFIRM",
                f"these data of the person would be removed from {real}: {listing(real).text()}\n"
                "run again with --yes to remove them",
            )
        shutil.rmtree(real)
        removed.append(str(real))
    for name in ("versions", "state"):
        target = place / name
        if target.is_dir() and not target.is_symlink():
            shutil.rmtree(target)
    current = place / "current"
    if current.is_symlink():
        current.unlink()
    for leftover in place.glob(".staging-*"):
        shutil.rmtree(leftover, ignore_errors=True)
    if place.is_dir() and not any(place.iterdir()):
        place.rmdir()
    return removed


def _refuse(error: Refused, code: int = 2) -> int:
    sys.stderr.write(f"{error}\n")
    return code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="installer.py")
    commands = parser.add_subparsers(dest="command", required=True)
    install_cmd = commands.add_parser("install")
    install_cmd.add_argument("--archive", type=Path, required=True)
    install_cmd.add_argument("--sums", type=Path, required=True)
    install_cmd.add_argument("--place", type=Path, required=True)
    uninstall_cmd = commands.add_parser("uninstall")
    uninstall_cmd.add_argument("--place", type=Path, required=True)
    uninstall_cmd.add_argument("--app-home", type=Path)
    uninstall_cmd.add_argument("--remove-data", action="store_true")
    uninstall_cmd.add_argument("--yes", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "install":
            done = install(args.archive, args.sums, args.place, _search_path())
            print(f"installed {done.version} in {done.root}")
            print("add this line to your shell profile yourself, nothing was changed for you:")
            print(done.path_line)
            print("nothing else was changed")
            return 0
        if args.remove_data and args.app_home is None:
            return _refuse(Refused("ERR_ARGS", "--remove-data needs --app-home"))
        removed = uninstall(args.place, args.app_home, args.remove_data, confirmed=args.yes)
        for item in removed:
            print(f"removed {item}")
        if args.app_home is not None and not args.remove_data:
            print(f"your data was kept, it is in {args.app_home}")
        return 0
    except Refused as error:
        return _refuse(error, 3 if error.code == "ERR_CONFIRM" else 2)


def _search_path() -> str | None:
    import os

    return os.environ.get("PATH")


if __name__ == "__main__":
    raise SystemExit(main())
