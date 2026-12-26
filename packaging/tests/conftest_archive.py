"""Builds the archive of this checkout for the install tests: real members, the debug kernel."""

from __future__ import annotations

import subprocess
from pathlib import Path

from contents import plan
from release import write_archive

from conftest import ROOT

DEBUG_KERNEL = ROOT / ".cache" / "target" / "debug" / "harness-kernel"
_KERNEL_CURRENT = False


def ensure_debug_kernel() -> None:
    """Brings the debug kernel up to the sources before an archive takes it: a kernel built
    before a migration was added would migrate to the old schema and fail the trial. Cargo does
    nothing when the build is current."""
    global _KERNEL_CURRENT
    if not _KERNEL_CURRENT:
        subprocess.run(
            [
                "cargo",
                "build",
                "--offline",
                "--locked",
                "-p",
                "harness-kernel",
                "--bin",
                "harness-kernel",
            ],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        _KERNEL_CURRENT = True


def build_archive(folder: Path, version: str = "0.1.0") -> tuple[Path, Path]:
    """Writes `<folder>/<name>.tar.gz` and its `SHA256SUMS` beside it; returns both paths."""
    from archive import sha256_of

    ensure_debug_kernel()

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
