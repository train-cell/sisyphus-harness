"""What has to be built before a release can be packed: the two programs, the production libraries
and the page of the Studio (plan section 16.6).

    python3.12 parts.py --out FOLDER

Everything comes from the checkout, offline and by the lock files. The folder of the checkout, the
home of the person and the name of the person are written into no program: the compilers call these
folders by other names (`--remap-path-prefix`), so two computers build the same bytes.

    bin/           harness-kernel, harness-code
    modules/       the production libraries of the command line
    library/       the Python libraries of the program
    page/          the built Studio
    page-modules/  the libraries that the page was built from: only their licences are read
    desktop/       the desktop app and its image, when desktop.py has built them
"""

from __future__ import annotations

import argparse
import os
import shlex
import shutil
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import prod_root
from contents import ROOT, Member, Refused, manifest, runtime_members

PROGRAMS = {"harness-kernel": "harness-kernel", "harness-code": "harness-codeidx"}


@dataclass(frozen=True)
class Parts:
    """A release has all of them. A test that looks at one thing builds with fewer."""

    kernel: Path
    code: Path | None = None
    modules: Path | None = None
    library: Path | None = None
    page: Path | None = None
    page_modules: Path | None = None
    # The app and its image. It is a file of its own, and a release can be without it.
    desktop: Path | None = None


def whole(folder: Path) -> Parts:
    """The parts that `make` has built. A release without one of them would be a program that stops
    in the middle of its work, so it is refused here. So is a kernel that was built for tests."""
    parts = Parts(
        kernel=folder / "bin" / "harness-kernel",
        code=folder / "bin" / "harness-code",
        modules=folder / "modules",
        library=folder / "library",
        page=folder / "page",
        page_modules=folder / "page-modules",
        desktop=folder / "desktop" if (folder / "desktop").is_dir() else None,
    )
    needed = (
        parts.kernel,
        folder / "bin" / "harness-code",
        folder / "modules" / "node_modules",
        folder / "library",
        folder / "page" / "index.html",
        folder / "page" / "m" / "index.html",
        folder / "page-modules" / "node_modules",
    )
    missing = [str(path.relative_to(folder)) for path in needed if not path.exists()]
    if missing:
        raise Refused("ERR_PARTS", f"{folder} has no {', no '.join(missing)}: run parts.py first")
    check_is_release(parts.kernel)
    # Everything else that ships is looked at when it is packed: not all that lies here does.
    programs = [Member(path.name, True, source=path) for path in needed[:2]]
    check_names_nobody(programs, ROOT, os.environ)
    return parts


def check_names_nobody(files: list[Member], root: Path, environ: Mapping[str, str]) -> None:
    """No file of a release says in which folder, and so by whom, it was built."""
    folders = {os.fsencode(folder) for folder, _name in other_names(root, root, environ)}
    for member in files:
        data = member.bytes()
        if any(folder in data for folder in folders):
            why = f"{member.arcname} names a folder of the computer that built it"
            raise Refused("ERR_PRIVATE", why)


def is_for_tests(said: str) -> bool:
    """Whether the help of a kernel offers to keep secrets in memory: only one for tests does."""
    stores = said.partition("--secret-store")[2].partition("[default: ")
    return "- memory:" in stores[0] or not stores[2].startswith("system]")


# What lets a test move the clock, kill the kernel at a point, play its sensors and choose the seed
# of an exam. A build of a release has none of their names in it.
TEST_HOOKS = (b"HARNESS_CLOCK", b"HARNESS_FAULT", b"HARNESS_SENSORS", b"HARNESS_EXAM_SEED")


def check_is_release(kernel: Path) -> None:
    done = subprocess.run([str(kernel), "--help"], capture_output=True, text=True, check=False)
    if done.returncode != 0 or "--secret-store" not in done.stdout:
        raise Refused("ERR_KERNEL", f"{kernel} does not start here: {done.stderr.strip()[-200:]}")
    if is_for_tests(done.stdout):
        raise Refused("ERR_KERNEL", f"{kernel} was built for tests: build it with parts.py")
    data = kernel.read_bytes()
    if left := [hook.decode() for hook in TEST_HOOKS if hook in data]:
        raise Refused("ERR_KERNEL", f"{kernel} has a hook for tests: {', '.join(left)}")


def other_names(root: Path, target: Path, environ: Mapping[str, str]) -> list[tuple[str, str]]:
    """The folders that no program may name, and what the compilers write for them. The compilers
    take the last one that fits, so the folder inside comes after the one around it."""
    home = environ.get("HOME", "")
    folders = [
        (Path(home), "/home"),
        (Path(environ.get("CARGO_HOME") or Path(home) / ".cargo"), "/cargo"),
        (Path(environ.get("RUSTUP_HOME") or Path(home) / ".rustup"), "/rustup"),
        (root, "/program"),
        (target, "/build"),
    ]
    found = {}
    for folder, name in folders:
        if len(folder.parts) > 1:
            found[str(folder.absolute())] = name
            found[str(folder.resolve())] = name
    return sorted(found.items(), key=lambda pair: len(pair[0]))


def _run(command: list[str], root: Path, environ: Mapping[str, str], what: str) -> None:
    done = subprocess.run(
        command, cwd=root, env=dict(environ), capture_output=True, text=True, check=False
    )
    if done.returncode != 0:
        said = (done.stderr.strip() or done.stdout.strip())[-600:]
        raise Refused("ERR_BUILD", f"{what} was not built: {said}")


def without_folders(names: list[tuple[str, str]], given: Mapping[str, str]) -> dict[str, str]:
    """The environment in which the compilers write the other names of the folders."""
    environ = {name: value for name, value in given.items() if name != "RUSTFLAGS"}
    # One word for each option, whatever is in the name of a folder: a space does not cut it.
    flags = [f"--remap-path-prefix={folder}={name}" for folder, name in names]
    # The linker takes no notes for a debugger over from the objects. They would be stripped later,
    # but the number of the program (LC_UUID) is made before, and they name the build folder.
    flags.append("-Clink-arg=-Wl,-S")
    environ["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
    # The `cc` crate reads these from one line. With this switch it reads them as a shell does, so a
    # folder with a space in its name is one word here too.
    given_flags = given.get("CFLAGS", "").split()
    c_flags = [f"-ffile-prefix-map={folder}={name}" for folder, name in names]
    environ["CFLAGS"] = shlex.join([*given_flags, *c_flags])
    environ["CC_SHELL_ESCAPED_FLAGS"] = "1"
    return environ


def build_programs(root: Path, out: Path, target: Path) -> None:
    environ = without_folders(other_names(root, target, os.environ), os.environ)
    environ["CARGO_TARGET_DIR"] = str(target)
    rust_target = manifest()["release"]["rust_target"]
    command = ["cargo", "build", "--release", "--locked", "--offline", "--target", rust_target]
    for package in PROGRAMS.values():
        command += ["-p", package]
    _run(command, root, environ, "a program")
    (out / "bin").mkdir(parents=True, exist_ok=True)
    for name in PROGRAMS:
        built = target / rust_target / "release" / name
        (out / "bin" / name).write_bytes(built.read_bytes())
        (out / "bin" / name).chmod(0o755)


def build_page(root: Path, out: Path) -> None:
    page = ["pnpm", "--filter", "@harness/web", "exec", "vite", "build"]
    _run(
        [*page, "--emptyOutDir", "--outDir", str(out.resolve() / "page")],
        root,
        os.environ,
        "the page",
    )
    # The phone's page is a build of its own, beside the Studio's, under `m`. The script of
    # `apps/web/package.json` runs both. The Studio's build has emptied the folder already, so this
    # one empties nothing.
    _run(
        [*page, "--mode", "phone", "--outDir", str(out.resolve() / "page" / "m")],
        root,
        os.environ,
        "the phone's page",
    )


def copy_library(root: Path, out: Path) -> None:
    """The Python libraries, apart from the checkout: a release signs them, and the checkout keeps
    its own as they came."""
    for member in runtime_members(root, set(manifest()["contents"]["skip_caches"])):
        final = out / "library" / member.arcname.removeprefix(manifest()["contents"]["library"])
        final.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(str(member.source), final)


def make(root: Path, out: Path, target: Path | None = None) -> None:
    """Builds every part into `out`. `target` is the build folder of cargo."""
    if out.exists() and any(out.iterdir()):
        raise Refused("ERR_EXISTS", f"{out} is not empty: a release is built into a new folder")
    out.mkdir(parents=True, exist_ok=True)
    build_programs(root, out, (target or out / "cargo").absolute())
    make_the_rest(root, out)


def make_the_rest(root: Path, out: Path) -> None:
    """Everything but the two programs: seconds, not minutes."""
    copy_library(root, out)
    build_page(root, out)
    prod_root.make(root, out / "modules")
    prod_root.make(root, out / "page-modules", "@harness/web...")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="parts.py")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--target", type=Path, help="the build folder of cargo")
    args = parser.parse_args(argv)
    try:
        make(args.root, args.out, args.target)
        whole(args.out)
    except Refused as error:
        sys.stderr.write(f"{error}\n")
        return 2
    print(f"parts: {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
