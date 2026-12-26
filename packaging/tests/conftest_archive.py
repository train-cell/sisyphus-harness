"""Builds the archive of this checkout for the install tests: real members, the debug kernel."""

from __future__ import annotations

import subprocess
from pathlib import Path

from contents import plan
from release import write_archive

from conftest import ROOT

DEBUG_KERNEL = ROOT / ".cache" / "target" / "debug" / "harness-kernel"


def build_archive(folder: Path, version: str = "0.1.0") -> tuple[Path, Path]:
    """Writes `<folder>/<name>.tar.gz` and its `SHA256SUMS` beside it; returns both paths."""
    from archive import sha256_of

    epoch = int(
        subprocess.run(
            ["git", "-C", str(ROOT), "log", "-1", "--format=%ct"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )
    members = plan(ROOT, DEBUG_KERNEL, version=version)
    archive = folder / f"sisyphus-{version}-test.tar.gz"
    write_archive(members, archive, epoch)
    sums = folder / "SHA256SUMS"
    sums.write_text(f"{sha256_of(archive)}  {archive.name}\n", encoding="utf-8")
    return archive, sums
