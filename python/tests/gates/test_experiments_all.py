"""Gate M2, clause 6 (plan §18, M2): the experiments run end to end on replay.

The command that a person types runs all five experiments in a home of its own. `--quick` takes one
task for each arm, so the test stays short. It must still name all five, each with every arm run, so
that no experiment is left out. The full run (`eval experiment all` without `--quick`) took 25
minutes on the computer of the builder; its numbers are in the trace, not in this test.

"On replay": every model of the experiments answers from a recording, on this computer
(`evals/experiments/lib/model-server.ts`), and the result says so with `tested-isolated`.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
EXPERIMENTS = ["e1", "e2", "e3", "e4", "e5"]


def test_all_five_experiments_run_end_to_end_from_one_command(tmp_path: Path) -> None:
    home, app, out = tmp_path / "home", tmp_path / "app", tmp_path / "out"
    home.mkdir()
    app.mkdir()
    env = {
        **os.environ,
        "APP_HOME": str(app),
        "HOME": str(home),
        "HARNESS_KERNEL_BIN": str(ROOT / ".cache" / "target" / "debug" / "harness-kernel"),
    }
    command = [
        "node",
        str(ROOT / "packages" / "cli" / "src" / "bin.ts"),
        "eval",
        "experiment",
        "all",
        "--quick",
        "--out",
        str(out),
        "--json",
    ]
    done = subprocess.run(
        command, env=env, cwd=ROOT, capture_output=True, text=True, timeout=1_500, check=False
    )
    assert done.returncode == 0, done.stderr[-3000:]
    # What a program reads is one line.
    (line,) = done.stdout.splitlines()
    said = json.loads(line)
    assert said["status"] == "tested-isolated"
    assert [one["id"] for one in said["experiments"]] == EXPERIMENTS
    for one in said["experiments"]:
        assert one["is_quick"] is True, one["id"]
        assert one["left_out"] == [], one["id"]
        assert one["arms"], one["id"]
        for arm in one["arms"]:
            assert arm["attempts"] > 0, (one["id"], arm["arm"])
        # An attempt that fails is an attempt too. Some arms fail a task on purpose, so this is
        # asked of each experiment and not of each arm. When nothing at all was solved, the machine
        # is broken, and its verdict says nothing about two ways of working.
        solved = {arm["arm"]: arm["solved"] for arm in one["arms"]}
        assert sum(solved.values()) > 0, (one["id"], solved)
