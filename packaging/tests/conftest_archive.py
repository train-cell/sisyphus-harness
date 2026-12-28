"""Archives of this checkout for the tests of the installation: real members, the debug kernel."""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import replace
from functools import cache
from pathlib import Path

from archive import sha256_of
from contents import Member, plan
from harness_protocol.brand_generated import COMMAND
from once import folder_of_the_check, is_the_check, made_once
from parts import Parts, make_the_rest
from release import build, write_archive

from conftest import ROOT

DEBUG_PROGRAMS = ROOT / ".cache" / "target" / "debug"
# What an upgrade itself looks at. The rest of the program is only more files.
SMALL = ("bin/", "release.json", "brand.toml", "packages/cli/")


@cache
def debug_kernel() -> Path:
    """The debug kernel, up to the sources: one built before a migration was added would migrate to
    the old schema and fail the trial. The check has built it already, and nobody may build while
    its tests run: cargo puts the program in its place anew also when nothing has changed."""
    kernel = DEBUG_PROGRAMS / "harness-kernel"
    if is_the_check():
        return kernel
    command = ["cargo", "build", "--offline", "--locked", "--bin", "harness-kernel"]
    subprocess.run(
        [*command, "--bin", "harness-code"], cwd=ROOT, check=True, capture_output=True, text=True
    )
    return kernel


def whole_release(folder: Path) -> tuple[Path, dict[str, Path], Parts]:
    """The parts of a release and the release that is packed from them: everything that a person
    gets, with programs that were built for tests. The real programs take minutes to build. All
    files of one check share it, and nobody writes into it; without a check it lies in `folder`."""
    place = (folder_of_the_check() or folder) / "whole"

    def make(empty: Path) -> dict[str, Path]:
        parts = empty / "parts"
        (parts / "bin").mkdir(parents=True)
        kernel = debug_kernel()
        for name in ("harness-kernel", "harness-code"):
            shutil.copy2(kernel.with_name(name), parts / "bin" / name)
        make_the_rest(ROOT, parts)
        return build(ROOT, parts_in(parts), empty / "release", version="0.1.0")

    dist = made_once(place, make)
    return place / "parts", dist, parts_in(place / "parts")


def parts_in(parts: Path) -> Parts:
    return Parts(
        kernel=parts / "bin" / "harness-kernel",
        code=parts / "bin" / "harness-code",
        modules=parts / "modules",
        library=parts / "library",
        page=parts / "page",
        page_modules=parts / "page-modules",
    )


def next_release(folder: Path) -> dict[str, Path]:
    """The same parts as the release after it: what a person upgrades to."""
    parts = whole_release(folder)[2]

    def make(empty: Path) -> dict[str, Path]:
        return build(ROOT, parts, empty / "release", version="0.1.1")

    return made_once((folder_of_the_check() or folder) / "next", make)


@cache
def members_of(version: str) -> tuple[Member, ...]:
    return tuple(plan(ROOT, debug_kernel(), version=version))


def with_schema(members: list[Member], schema: int) -> list[Member]:
    """The same release, that says that it knows the ledger up to `schema`."""
    changed = []
    for member in members:
        if member.arcname == "release.json":
            facts = {**json.loads(member.bytes()), "program_schema": schema}
            member = replace(member, data=json.dumps(facts).encode("utf-8"))
        changed.append(member)
    return changed


def build_archive(
    folder: Path, version: str = "0.1.0", *, small: bool = False, schema: int | None = None
) -> tuple[Path, Path]:
    """Writes `<folder>/<name>.tar.gz` and its `SHA256SUMS` beside it; returns both paths."""
    members = [
        member for member in members_of(version) if not small or member.arcname.startswith(SMALL)
    ]
    if schema is not None:
        members = with_schema(members, schema)
    folder.mkdir(parents=True, exist_ok=True)
    archive = folder / f"{COMMAND}-{version}-test.tar.gz"
    write_archive(members, archive, 1_766_700_000)
    sums = folder / "SHA256SUMS"
    sums.write_text(f"{sha256_of(archive)}  {archive.name}\n", encoding="utf-8")
    return archive, sums
