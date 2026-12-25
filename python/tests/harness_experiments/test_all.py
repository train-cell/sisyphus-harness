"""All experiments from one command, and their page (plan §11.6). The command, the runs and the
Arena are the real ones, with two small experiments of the test's own."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from harness_experiments.result import RESULT_FILE
from tests.harness_experiments.lab import Lab, answer, says

LONG_S = 600.0


def _two(folder: Path) -> Lab:
    lab = Lab(folder)
    second = lab.root / "e2"
    shutil.copytree(lab.folder, second)
    path = second / "experiment.json"
    path.write_text(json.dumps({**lab.settings, "id": "e2"}), encoding="utf-8")
    return lab


def _said(*words: str) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, "-m", "harness_experiments", *words]
    return subprocess.run(command, capture_output=True, text=True, timeout=LONG_S)


def test_one_command_runs_all_and_the_page_is_made_from_what_it_stored(tmp_path: Path) -> None:
    lab, out, shelf = _two(tmp_path), tmp_path / "out", tmp_path / "shelf"
    done = _said("run", "all", "--here", str(lab.root), "--out", str(out))
    assert done.returncode == 0, done.stderr
    # What a program reads is one line, and what is going on stands beside it.
    (line,) = done.stdout.splitlines()
    said = json.loads(line)
    assert (said["status"], said["out"]) == ("tested-isolated", str(out))
    assert [one["id"] for one in said["experiments"]] == ["e1", "e2"]
    for one in said["experiments"]:
        solved = [(arm["solved"], arm["attempts"]) for arm in one["arms"]]
        # The folder is gone when somebody reads this, so the reason has to stand here.
        assert solved == [(2, 2)] * 3, (one["left_out"], done.stderr)
    assert "e1: registered as" in done.stderr
    assert "e2: registered as" in done.stderr

    written = _said("report", "--from", str(out), "--into", str(shelf))
    assert written.returncode == 0, written.stderr
    page = (shelf / "EXPERIMENTS.md").read_text(encoding="utf-8")
    assert "## E1 · A test" in page
    assert "## E2 · A test" in page
    assert "**Status: `tested-isolated`.**" in page
    assert _said("report", "--check", "--into", str(shelf)).returncode == 0


def test_one_that_breaks_off_does_not_stop_the_others_and_nothing_is_called_done(
    tmp_path: Path,
) -> None:
    lab, out = _two(tmp_path), tmp_path / "out"
    played = lab.root / "e2" / "played" / "el-price.json"
    recorded = json.loads(played.read_text(encoding="utf-8"))
    gap = {**says(answer(41)), "when": {"contains": "nobody says this"}}
    recorded["models"]["played"] = [gap]
    played.write_text(json.dumps(recorded), encoding="utf-8")
    done = _said("run", "all", "--quick", "--here", str(lab.root), "--out", str(out))
    assert (done.returncode, done.stdout) == (2, "")
    assert "ERR_EXPERIMENT_FAILED: broke off: e2" in done.stderr
    assert "ERR_RECORDING_GAP" in done.stderr
    assert (out / "e1" / RESULT_FILE).is_file()
    assert not (out / "e2" / RESULT_FILE).exists()


def test_one_with_wrong_settings_is_named_before_any_of_them_begins(tmp_path: Path) -> None:
    lab, out = _two(tmp_path), tmp_path / "out"
    path = lab.root / "e2" / "experiment.json"
    path.write_text(json.dumps({**lab.settings, "id": "e2", "win": ""}), encoding="utf-8")
    done = _said("run", "all", "--here", str(lab.root), "--out", str(out))
    assert (done.returncode, done.stdout) == (2, "")
    assert "ERR_EXPERIMENT_SETTINGS: e2: win is no text" in done.stderr
    assert not out.exists()
