"""The command line follows its links to the folder of its own version (plan 16.6, review 18).

A person links `~/bin/<command>` to `current/bin/<command>`. The launcher must start the program of
the version that is running, not the program of the folder that holds the link.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from contents import launcher_bytes


def test_a_link_to_the_launcher_starts_the_program_of_its_own_version(tmp_path: Path) -> None:
    place = tmp_path / "place"
    version = place / "versions" / "0.1.0"
    (version / "bin").mkdir(parents=True)
    (version / ".venv" / "bin").mkdir(parents=True)
    (version / "packages" / "cli" / "src").mkdir(parents=True)
    launcher = version / "bin" / "sisyphus"
    launcher.write_bytes(launcher_bytes())
    launcher.chmod(0o755)
    node = version / ".venv" / "bin" / "node"
    node.write_text('#!/bin/sh\necho "$@"\n', encoding="utf-8")
    node.chmod(0o755)
    (version / "packages" / "cli" / "src" / "bin.ts").write_text("", encoding="utf-8")
    (place / "current").symlink_to(Path("versions") / "0.1.0")
    home = tmp_path / "home"
    (home / "bin").mkdir(parents=True)
    link = home / "bin" / "sisyphus"
    link.symlink_to(place / "current" / "bin" / "sisyphus")
    done = subprocess.run(
        [str(link), "task"],
        capture_output=True,
        text=True,
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == f"{version.resolve()}/packages/cli/src/bin.ts task"
