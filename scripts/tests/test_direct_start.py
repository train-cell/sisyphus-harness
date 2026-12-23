"""The tools start directly, as the plan calls them (§19.3): `scripts/trace.py --all`.

The `python3` of a machine can be older than the project, so the first line of a tool names the
version.
"""

import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
TOOLS = sorted(
    path.relative_to(ROOT).as_posix()
    for path in (ROOT / "scripts").glob("*.py")
    if os.access(path, os.X_OK)
)


def test_there_are_tools() -> None:
    assert {"scripts/trace.py", "scripts/gate.py", "scripts/codegen.py"} <= set(TOOLS)


@pytest.mark.parametrize("tool", TOOLS)
def test_a_tool_starts_with_the_python_of_the_project(tool: str) -> None:
    # The order that a person's terminal has: what the system brings comes first.
    path = f"/usr/bin{os.pathsep}{os.environ['PATH']}"
    shown = subprocess.run(
        [str(ROOT / tool), "--help"],
        env={**os.environ, "PATH": path},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert shown.returncode == 0, shown.stderr
    assert (ROOT / tool).read_text("utf-8").splitlines()[0] == "#!/usr/bin/env python3.12"


def test_the_check_of_the_trace_runs_when_it_is_started_directly() -> None:
    shown = subprocess.run(
        [str(ROOT / "scripts/trace.py"), "--table"],
        env={**os.environ, "PATH": f"/usr/bin{os.pathsep}{os.environ['PATH']}"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert shown.returncode == 0, shown.stderr
    assert "M0.1" in shown.stdout
