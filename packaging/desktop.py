"""The desktop app of a release: the app, its image, and the cask of Homebrew that names it (plan
H14 P7, §16.6). It is a file of its own beside the archive, because the app holds neither Node nor
the kernel: it starts the program that the installer has put into the home (docs/guides/DESKTOP.md).

`apps/desktop/build.sh` builds it for developers. For a release the compilers call the folders of
this computer by other names, the notices go into the app, and the image comes last: whoever signs
the app does it between the two (sign.py).

    python3.12 desktop.py --image FOLDER    makes the image of the app in the folder anew
"""

from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import tomllib
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from contents import PACKAGING, ROOT, Member, Refused, manifest
from notices import Shipped, text_of
from parts import check_names_nobody, other_names, without_folders

from crates import linked

FOLDER = "desktop"
BUILT_IN = Path("/private/tmp/harness-desktop-build")
BUILT_FROM = (
    "apps/desktop",
    "crates",
    "schemas",
    "scripts",
    "brand.toml",
    "Cargo.toml",
    "Cargo.lock",
)
NOTICES = Path("Contents") / "Resources" / "NOTICES.txt"


def _brand(root: Path) -> dict[str, Any]:
    with (root / "brand.toml").open("rb") as handle:
        return dict(tomllib.load(handle))


def _run(command: list[str], environ: dict[str, str] | None = None) -> None:
    done = subprocess.run(command, capture_output=True, text=True, env=environ, check=False)
    if done.returncode != 0:
        said = (done.stderr.strip() or done.stdout.strip())[-600:]
        raise Refused("ERR_DESKTOP", f"{Path(command[0]).name} failed: {said}")


def build_app(root: Path, out: Path) -> None:
    """Builds the app of the checkout into `out/desktop`, with its notices, and then its image."""
    name = f"{_brand(root)['name']}.app"
    folder = out / FOLDER
    folder.mkdir(parents=True)
    with _neutral_copy(root) as copy:
        environ = without_folders(other_names(copy, copy, os.environ), os.environ)
        _run([str(copy / "apps" / "desktop" / "build.sh")], environ)
        shutil.copytree(copy / ".cache" / "desktop" / name, folder / name, symlinks=True)
    crates = linked(root, ("desktop-shell",), "apps/desktop")
    libraries = [
        Shipped("cargo", crate.name, crate.version, crate.licence, crate.texts)
        for crate in crates
        if not crate.is_own
    ]
    own = [crate.name for crate in crates if crate.is_own]
    (folder / name / NOTICES).write_text(text_of(libraries, own, []), encoding="utf-8")
    make_image(folder)


@contextmanager
def _neutral_copy(root: Path) -> Iterator[Path]:
    """What the app is built from, in a folder with the same name on every computer. The window
    library writes the folder of its manifest into the program (`CARGO_MANIFEST_DIR`), and no option
    of a compiler gives that one another name."""
    try:
        BUILT_IN.mkdir(mode=0o700)
    except FileExistsError as error:
        why = f"{BUILT_IN} is there: another build works, or was cut off. Look, then remove it"
        raise Refused("ERR_DESKTOP", why) from error
    try:
        listed = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z", *BUILT_FROM],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        for name in filter(None, listed.split("\0")):
            (BUILT_IN / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(root / name, BUILT_IN / name)
        # The libraries that were fetched before: `scripts/env.sh` looks for them here.
        (BUILT_IN / ".cache").mkdir()
        cargo = Path(os.environ.get("CARGO_HOME") or Path.home() / ".cargo")
        (BUILT_IN / ".cache" / "cargo").symlink_to(cargo.resolve())
        yield BUILT_IN
    finally:
        shutil.rmtree(BUILT_IN)


def make_image(folder: Path) -> Path:
    """The image of the one app in the folder. `makehybrid` writes it without mounting it, so
    nothing appears on the desktop meanwhile."""
    app = _app_in(folder)
    image = app.with_suffix(".dmg")
    image.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory(dir=folder, prefix=".image-") as temporary:
        inside, raw = Path(temporary) / "inside", Path(temporary) / "raw.dmg"
        inside.mkdir()
        shutil.copytree(app, inside / app.name, symlinks=True)
        (inside / "Applications").symlink_to("/Applications")
        hybrid = ["hdiutil", "makehybrid", "-quiet", "-hfs", "-hfs-volume-name", app.stem]
        _run([*hybrid, "-o", str(raw), str(inside)])
        _run(["hdiutil", "convert", "-quiet", str(raw), "-format", "UDZO", "-o", str(image)])
        _run(["hdiutil", "verify", "-quiet", str(image)])
    return image


def _app_in(folder: Path) -> Path:
    apps = sorted(folder.glob("*.app"))
    if len(apps) != 1:
        raise Refused("ERR_DESKTOP", f"{folder} has {len(apps)} apps and not one")
    return apps[0]


def image_of(root: Path, folder: Path, version: str) -> Path:
    """The image that a release takes. Its app is of this version and of this name, has its notices,
    and does not name anybody who built it."""
    app = _app_in(folder)
    with (app / "Contents" / "Info.plist").open("rb") as handle:
        facts = plistlib.load(handle)
    brand = _brand(root)
    wanted = {
        "CFBundleName": brand["name"],
        "CFBundleIdentifier": brand["bundle_id"],
        "CFBundleShortVersionString": version,
    }
    for key, value in wanted.items():
        if facts.get(key) != value:
            raise Refused("ERR_DESKTOP", f"the app has {key} {facts.get(key)}, and not {value}")
    if not (app / NOTICES).is_file() or not app.with_suffix(".dmg").is_file():
        raise Refused("ERR_DESKTOP", f"{app} has no notices or no image: build it for a release")
    files = [path for path in sorted(app.rglob("*")) if path.is_file()]
    members = [Member(path.relative_to(folder).as_posix(), False, source=path) for path in files]
    check_names_nobody(members, root, os.environ)
    return app.with_suffix(".dmg")


def render_cask(root: Path, image: Path, digest: str, version: str) -> str:
    """The cask, with the name and the digest of the image as it lies in the release."""
    brand, homebrew = _brand(root), manifest()["homebrew"]
    values = {
        "TOKEN": f"{brand['command']}-desktop",
        "COMMAND": str(brand["command"]),
        "VERSION": version,
        "SHA256": digest,
        "URL": f"{homebrew['download_base']}/{image.name}",
        "NAME": str(brand["name"]),
        "HOMEPAGE": homebrew["homepage"],
        "BUNDLE_ID": str(brand["bundle_id"]),
        "HOME_DIR": str(brand["home_dir"]),
    }
    text = (PACKAGING / "homebrew" / "cask.rb.tmpl").read_text(encoding="utf-8")
    for key, value in values.items():
        text = text.replace(f"@{key}@", value)
    return text


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="desktop.py")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--image", type=Path, required=True, help="the folder with the app")
    args = parser.parse_args(argv)
    try:
        print(f"image: {make_image(args.image)}")
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
