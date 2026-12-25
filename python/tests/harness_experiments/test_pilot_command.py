"""The command of the pilot: it goes on after a stop, ends what it has started, and mixes nothing
(plan §11.4). The scenarios that it runs here are the real ones."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import locked
from harness_experiments.kernel import ROOT
from harness_experiments.pilot.__main__ import names_of
from harness_experiments.pilot.person import PROGRAM, Json, node
from harness_experiments.pilot.summary import ABOUT, COMMIT, RESULTS
from tests.harness_protocol.client_support import quiet_computer

PATIENCE_S = 600
RUN = (sys.executable, "-m", "harness_experiments.pilot", "run")


def _env(folder: Path) -> dict[str, str]:
    return {**os.environ, "HARNESS_SENSORS": str(quiet_computer(folder / "home"))}


def _run(folder: Path, *words: str) -> tuple[int, Json | None, str]:
    done = subprocess.run(
        [*RUN, *words], cwd=ROOT, env=_env(folder), capture_output=True, text=True,
        timeout=PATIENCE_S, check=False,
    )  # fmt: skip
    return done.returncode, json.loads(done.stdout) if done.stdout else None, done.stderr


def _without_time(said: Json) -> list[Json]:
    return [{**one, "seconds": 0, "day": ""} for one in said["scenarios"]]


def test_a_scenario_runs_once_and_is_not_mixed_with_another_kind_of_run(tmp_path: Path) -> None:
    out = tmp_path / "τα αποτελέσματα"
    code, said, notes = _run(tmp_path, "a1", "--out", str(out))
    assert code == 0, notes
    assert said is not None
    assert (said["status"], said["ok"], said["quick"], said["stories"]) == (
        "tested-isolated",
        True,
        False,
        [],
    )
    [a1] = said["scenarios"]
    assert [one["passes"] for one in a1["changes"]] == [True, False]
    for language in ("el", "en"):
        before, after = a1["before"][language]["f1"], a1["changes"][0]["after"][language]["f1"]
        assert after > before
    assert a1["changes"][0]["worse"] == []
    # The change that is too wide is better in the unseen requests as well, and has to be refused.
    assert a1["changes"][1]["after"]["en"]["f1"] > a1["before"]["en"]["f1"]

    # From the beginning in another folder: the same result, without the time.
    code, twin, notes = _run(tmp_path, "a1", "--out", str(tmp_path / "again"))
    assert (code, twin and _without_time(twin)) == (0, _without_time(said))

    code, again, notes = _run(tmp_path, "a1", "--out", str(out))
    assert (code, again) == (0, said)
    assert "a1: was done before" in notes
    # When the rule lets the change through that is too wide, the command says so with its code.
    kept = out / RESULTS / "a1.json"
    right = kept.read_text(encoding="utf-8")
    wrong = json.loads(right)
    wrong["changes"][1]["passes"] = True
    kept.write_text(json.dumps(wrong), encoding="utf-8")
    code, bad, notes = _run(tmp_path, "a1", "--out", str(out))
    assert bad is not None, notes
    assert (code, bad["ok"], bad["scenarios"][0]["ok"]) == (1, False, False)
    kept.write_text(right, encoding="utf-8")
    code, said, notes = _run(tmp_path, "a1", "--quick", "--out", str(out))
    assert (code, said) == (2, None)
    assert "ERR_PILOT_PLACE: this folder has another run" in notes
    # The program was changed since, and another commit alone is no change.
    place = out / ABOUT
    about = json.loads(place.read_text(encoding="utf-8"))
    place.write_text(json.dumps({**about, COMMIT: "ab" * 20}), encoding="utf-8")
    code, again, notes = _run(tmp_path, "a1", "--out", str(out))
    assert code == 0, notes
    place.write_text(json.dumps({**about, "program": "ab" * 32}), encoding="utf-8")
    code, said, notes = _run(tmp_path, "a1", "--out", str(out))
    assert (code, said) == (2, None)
    assert "ERR_PILOT_PLACE: this folder has another run" in notes


@pytest.mark.parametrize(
    ("words", "why"),
    [
        (("a3",), "ERR_PILOT_UNKNOWN: there is no scenario 'a3'"),
        (("a1", "--out", str(ROOT / "runs")), "ERR_PILOT_PLACE"),
    ],
)
def test_a_wrong_wish_starts_nothing(tmp_path: Path, words: tuple[str, ...], why: str) -> None:
    code, said, notes = _run(tmp_path, *words)
    assert (code, said) == (2, None)
    assert why in notes
    assert not (ROOT / "runs").exists()


@pytest.mark.parametrize("by", [signal.SIGTERM, signal.SIGKILL])
def test_a_stop_ends_everything_and_the_same_command_goes_on(
    tmp_path: Path, by: signal.Signals
) -> None:
    out = tmp_path / "out"
    words = [*RUN, "a4", "--quick", "--out", str(out)]
    steps = out / "no-gain" / "steps"
    with subprocess.Popen(words, cwd=ROOT, env=_env(tmp_path), stderr=subprocess.PIPE) as running:
        until = time.monotonic() + PATIENCE_S
        while not (steps / "talk-001.json").is_file():
            assert running.poll() is None
            assert time.monotonic() < until
            time.sleep(0.05)
        running.send_signal(by)
        # Everything that it has started can write there, so this is over when all of them are.
        _, notes = running.communicate(timeout=PATIENCE_S)
    assert running.returncode == (130 if by == signal.SIGTERM else -signal.SIGKILL)
    assert b"ERR_INTERRUPTED" in notes
    # No kernel, no played model and no program of a conversation is left.
    base = names_of(out.resolve(), "no-gain")
    listed = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True, check=True)
    assert [
        line for line in listed.stdout.splitlines() if str(out) in line or str(base) in line
    ] == []
    assert not base.exists()
    first = (steps / "talk-001.json").read_bytes()
    assert not (out / "results").exists()

    code, said, notes_again = _run(tmp_path, "a4", "--quick", "--out", str(out))
    assert code == 0, notes_again
    assert said is not None
    assert (said["ok"], [one["id"] for one in said["scenarios"]]) == (True, ["a4"])
    assert [(one["id"], one["got"]["status"]) for one in said["stories"]] == [("no-gain", "staged")]
    assert (steps / "talk-001.json").read_bytes() == first


def _is_free(place: Path) -> bool:
    try:
        with locked(place):
            return True
    except ArenaError as busy:
        assert busy.code == "ERR_RUN_BUSY"
        return False


def _wait_until(comes: Callable[[], bool], running: subprocess.Popen[Any] | None = None) -> None:
    until = time.monotonic() + PATIENCE_S
    while not comes():
        assert running is None or running.poll() is None
        assert time.monotonic() < until
        time.sleep(0.05)


def test_a_killed_command_line_ends_its_pilot(tmp_path: Path) -> None:
    out = tmp_path / "out"
    steps = out / "no-gain" / "steps"
    words = [node(), str(PROGRAM), "eval", "pilot", "a4", "--quick", "--out", str(out)]
    env = _env(tmp_path)
    with subprocess.Popen(words, cwd=tmp_path, env=env, stderr=subprocess.DEVNULL) as running:
        # From here on it says nothing for a while, as in a trial. With a message it would find out
        # that nobody reads them any more.
        _wait_until((steps / "found.json").is_file, running)
        running.kill()
    _wait_until(lambda: _is_free(out / "at-work" / "no-gain"))
    assert not (steps / "proposed.json").exists()
    code, said, notes = _run(tmp_path, "a4", "--quick", "--out", str(out))
    assert code == 0, notes
    assert said is not None
    assert said["ok"]


def test_the_next_start_waits_for_one_that_was_killed(tmp_path: Path) -> None:
    out = tmp_path / "out"
    words = [*RUN, "a1", "--quick", "--out", str(out)]
    # stands in: a killed run that has something to end. It holds this lock until then.
    with locked(out / "at-work" / "a1"):
        running = subprocess.Popen(
            words, cwd=ROOT, env=_env(tmp_path), stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE, text=True,
        )  # fmt: skip
        assert running.stderr is not None
        told = next(line for line in running.stderr if "the results are kept in" not in line)
        assert "a1: waits for an earlier run in this folder" in told
        assert not (out / "results").exists()
    _, notes = running.communicate(timeout=PATIENCE_S)
    assert running.returncode == 0, notes
    assert (out / "results" / "a1.json").is_file()
