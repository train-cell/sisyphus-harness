"""A program that asks a model for a text, and is stopped in the middle (plan §10.1, H13). Whoever
asks for us has a run with a limit and money, so it hears of the stop before it is ended."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
from harness_eval.arena.processes import Identity
from harness_memory.long_command import told_first
from tests.harness_protocol.client_support import REPO_ROOT

# These programs do nothing but wait, so nobody needs longer.
PATIENCE_S = 60
# stands in: the program of ours that asks a model. It ends its run when it is told to.
ENDS_ITS_RUN = """
import pathlib, signal, sys, time
place = pathlib.Path(sys.argv[1])
def ends(number, frame):
    (place / "told").touch()
    if sys.argv[2] == "ends":
        time.sleep(0.3)
        (place / "ended its run").touch()
        sys.exit(130)
signal.signal(signal.SIGTERM, ends)
(place / "asked").touch()
while True:
    time.sleep(0.05)
"""
ENGINE = """
import signal, sys
from harness_memory import long_command
from harness_memory.distill.author import CommandAuthor
signal.signal(signal.SIGTERM, long_command._stop)
try:
    CommandAuthor([sys.executable, "-c", *sys.argv[1:]]).ask({"wanted": "a line"})
except KeyboardInterrupt:
    sys.exit(3)
"""


def _until(place: Path) -> None:
    end = time.monotonic() + PATIENCE_S
    while not place.exists():
        assert time.monotonic() < end, place.name
        time.sleep(0.02)


def _asking(place: Path, how: str) -> subprocess.Popen[bytes]:
    words = [sys.executable, "-c", ENGINE, ENDS_ITS_RUN, str(place), how]
    engine = subprocess.Popen(words, cwd=REPO_ROOT / "python", env={**os.environ})
    _until(place / "asked")
    return engine


@pytest.mark.parametrize("number", [signal.SIGINT, signal.SIGTERM])
def test_whoever_asks_a_model_for_us_hears_of_a_stop_and_ends_its_run(
    tmp_path: Path, number: signal.Signals
) -> None:
    engine = _asking(tmp_path, "ends")
    engine.send_signal(number)
    assert engine.wait(PATIENCE_S) == 3
    assert (tmp_path / "ended its run").exists()


def test_one_that_does_not_listen_is_ended_and_a_second_stop_does_not_wait_for_it(
    tmp_path: Path,
) -> None:
    engine = _asking(tmp_path, "stays")
    engine.send_signal(signal.SIGTERM)
    _until(tmp_path / "told")
    begun = time.monotonic()
    engine.send_signal(signal.SIGTERM)
    assert engine.wait(PATIENCE_S) == 3
    # It would have had five seconds.
    assert time.monotonic() - begun < 4


def test_after_the_answer_a_stop_is_heard_by_whoever_heard_it_before() -> None:
    """Else a stop that comes later would go to a number that may be somebody else's by then."""
    numbers = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    before = [signal.getsignal(number) for number in numbers]
    with told_first():
        assert signal.getsignal(signal.SIGINT) != before[0]
    assert [signal.getsignal(number) for number in numbers] == before


def test_a_stop_before_the_program_has_a_name_here_reaches_it_too(tmp_path: Path) -> None:
    """Between its start and that moment lies a look at every process, which takes its time."""
    words = [sys.executable, "-c", ENDS_ITS_RUN, str(tmp_path), "ends"]
    with pytest.raises(KeyboardInterrupt), told_first() as begins:
        model = subprocess.Popen(words, start_new_session=True)
        _until(tmp_path / "asked")
        signal.raise_signal(signal.SIGINT)
        assert model.poll() is None
        begins(Identity(model.pid, None, None))
    assert (tmp_path / "ended its run").exists()
    assert model.wait(PATIENCE_S) == 130


def test_a_stop_is_heard_when_nothing_begins_and_a_second_one_does_not_wait() -> None:
    steps = []
    with pytest.raises(KeyboardInterrupt), told_first():
        signal.raise_signal(signal.SIGINT)
        steps.append("goes on")
    with pytest.raises(KeyboardInterrupt), told_first():
        signal.raise_signal(signal.SIGINT)
        signal.raise_signal(signal.SIGINT)
        steps.append("never")
    assert steps == ["goes on"]
