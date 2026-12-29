"""The command line follows its links to the folder of its own version (plan 16.6, review 18).

A person links `~/bin/<command>` to `current/bin/<command>`. The launcher must start the program of
the version that is running, not the program of the folder that holds the link.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from contents import launcher_bytes
from harness_protocol.brand_generated import COMMAND


def a_version(place: Path) -> Path:
    """An installed version whose Node only says how it was started."""
    version = place / "versions" / "0.1.0"
    (version / "bin").mkdir(parents=True)
    (version / ".venv" / "bin").mkdir(parents=True)
    (version / "packages" / "cli" / "src").mkdir(parents=True)
    launcher = version / "bin" / COMMAND
    launcher.write_bytes(launcher_bytes())
    launcher.chmod(0o755)
    node = version / ".venv" / "bin" / "node"
    node.write_text('#!/bin/sh\necho "$@"\n', encoding="utf-8")
    node.chmod(0o755)
    (version / "packages" / "cli" / "src" / "bin.ts").write_text("", encoding="utf-8")
    (place / "current").symlink_to(Path("versions") / "0.1.0")
    return version


def test_a_link_to_the_launcher_starts_the_program_of_its_own_version(tmp_path: Path) -> None:
    place = tmp_path / "place"
    version = a_version(place)
    home = tmp_path / "home"
    (home / "bin").mkdir(parents=True)
    link = home / "bin" / COMMAND
    link.symlink_to(place / "current" / "bin" / COMMAND)
    done = subprocess.run(
        [str(link), "task"],
        capture_output=True,
        text=True,
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == f"{version.resolve()}/packages/cli/src/bin.ts task"


def test_a_shell_that_looks_for_folders_elsewhere_starts_the_same_program(tmp_path: Path) -> None:
    """`cd` takes a name without a slash in front from the folders of CDPATH first."""
    version = a_version(tmp_path / "place")
    done = subprocess.run(
        [f"bin/{COMMAND}", "task"],
        capture_output=True,
        text=True,
        env={"PATH": "/usr/bin:/bin", "CDPATH": "/usr"},
        cwd=tmp_path / "place" / "current",
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == f"{version.resolve()}/packages/cli/src/bin.ts task"
