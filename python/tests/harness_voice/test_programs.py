"""Programs of others: no network, limits of time, memory and size, and an end together with the
voice, also when that was killed (§13, H9)."""

from __future__ import annotations

import errno
import itertools
import json
import os
import signal
import socket
import struct
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from harness_voice import programs
from harness_voice.convert import ffmpeg
from harness_voice.folder import SoundFolder
from tests.harness_voice.voice_support import (
    PYTHON_FOLDER,
    STAND_IN,
    Desk,
    as_text,
    ask,
    m4a_with_sound,
    ogg,
    tone,
)

MARK = b"\x11\x22\x33\x44\x55\x66"


def wait_until(is_so: Callable[[], bool], what: str) -> None:
    end = time.monotonic() + 60
    while not is_so():
        assert time.monotonic() < end, f"this never came: {what}"
        time.sleep(0.02)


def is_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_a_program_cannot_reach_the_network(desk: Desk) -> None:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port = server.getsockname()[1]
        assert ask(desk.with_ear(call=port), "hear", data=as_text(tone()))["ok"]
        assert desk.called["network"] != "open"
        # The same call works from here, so it was the wall that stopped it.
        socket.create_connection(("127.0.0.1", port), timeout=5).close()


def test_without_a_wall_no_program_starts(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    worker = desk.with_ear()
    # stands in: a computer that has neither sandbox-exec nor bubblewrap.
    monkeypatch.setattr("harness_voice.wall.SANDBOX_EXEC", Path("/nowhere"))
    monkeypatch.setattr("harness_voice.wall.BWRAP_IN", "/nowhere")
    error = ask(worker, "hear", data=as_text(tone()))["error"]
    assert error["code"] == "ERR_VOICE_OPEN"
    assert not desk.model.with_name("called.json").exists()
    assert ask(worker, "status")["ok"]["wall"] == ""


def killed_worker(desk: Desk, number: signal.Signals) -> int:
    """Ends a worker while its program works, and gives the number of what that had started."""
    code = (
        "import sys\nfrom harness_voice import hearing\nfrom harness_voice.worker import main\n"
        f"hearing.WhisperCpp.__init__.__defaults__ = ({STAND_IN!r}, 'whisper.cpp')\n"
        "sys.exit(main())\n"
    )
    child = desk.model.with_name("child")
    child.unlink(missing_ok=True)
    with subprocess.Popen(
        [sys.executable, "-c", code, "--app-home", str(desk.home)],
        cwd=PYTHON_FOLDER, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True,
    ) as worker:  # fmt: skip
        try:
            assert worker.stdin is not None
            line = {"id": "1", "op": "hear", "data": as_text(tone() + MARK)}
            worker.stdin.write(json.dumps(line) + "\n")
            worker.stdin.flush()
            wait_until(child.exists, "the work of the program")
            root = desk.home / "plugins" / "voice" / "tmp"
            assert root.stat().st_mode & 0o777 == 0o700
            assert desk.files() != []
            # Another worker begins meanwhile and lets this work alone.
            assert SoundFolder(desk.home).sweep() == 0
        finally:
            worker.send_signal(number)
    return int(child.read_text())


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT, signal.SIGKILL])
def test_a_worker_that_is_ended_or_killed_leaves_no_sound_and_no_program(
    desk: Desk, number: signal.Signals
) -> None:
    desk.with_ear(sleep=600, child=True)
    child = killed_worker(desk, number)
    # Nobody has to start the voice again for that.
    wait_until(lambda: desk.files() == [], "the end of the sound")
    wait_until(lambda: not is_alive(child), "the end of what the program started")


def test_a_program_has_limits_of_time_and_memory_and_its_child_ends_with_it(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    child = desk.model.with_name("child")
    worker = desk.with_ear(sleep=600, child=True)
    for seconds in (1.5, 6.0, 24.0):
        # On a busy machine the program needs longer until it has started its child.
        monkeypatch.setattr("harness_voice.worker.HEAR_SECONDS", seconds)
        error = ask(worker, "hear", data=as_text(tone()))["error"]
        assert (error["code"], "it took more than" in error["detail"]) == ("ERR_VOICE_FAILED", True)
        if child.exists():
            break
    wait_until(lambda: not is_alive(int(child.read_text())), "the end of the child")
    model = json.dumps({"eat": 400 << 20, "sleep": 600})
    desk.model.write_text(model)
    folder = desk.home / "work-1"
    folder.mkdir()
    done = programs.run([STAND_IN, "-m", str(desk.model)], folder, 60.0, memory=200 << 20)
    # Linux gives a program no more than that, and then it ends by itself.
    is_refused = sys.platform != "darwin" and done.code != 0
    assert done.stopped == "it took too much memory" or is_refused


def test_a_sound_goes_also_when_a_program_locks_its_folder(desk: Desk) -> None:
    assert ask(desk.with_ear(lock=True), "hear", data=as_text(tone()))["ok"]
    assert desk.files() == []
    assert list((desk.home / "plugins" / "voice" / "tmp").iterdir()) == []


def test_a_full_disk_leaves_no_sound(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    worker = desk.with_ear()
    original = Path.write_bytes

    def full(self: Path, data: bytes) -> int:
        original(self, data[: len(data) // 2])
        raise OSError(errno.ENOSPC, "No space left on device", str(self))

    # stands in: a full disk, which a test cannot make without the rights of an administrator. The
    # program after it is never reached.
    monkeypatch.setattr(Path, "write_bytes", full)
    monkeypatch.setattr("harness_voice.convert.ffmpeg", lambda: "/usr/bin/ffmpeg")
    error = ask(worker, "hear", data=as_text(ogg(5)))["error"]
    assert (error["code"], error["detail"]) == ("ERR_VOICE_FAILED", f"OSError {errno.ENOSPC}")
    assert desk.files() == []


# What ffmpeg gets


def test_ffmpeg_reads_one_file_of_one_kind_with_limits(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    # stands in: ffmpeg, with a program that keeps the words that it was started with.
    monkeypatch.setattr("harness_voice.convert.ffmpeg", lambda: STAND_IN)
    error = ask(desk.with_ear(code=1), "hear", data=as_text(ogg(5)))["error"]
    assert (error["code"], error["detail"]) == ("ERR_VOICE_FILE", "ffmpeg: exit code 1")
    command = [STAND_IN, *desk.called["words"]]
    at = command.index("-i")
    option = dict(itertools.pairwise(command[: at + 1]))
    assert (option["-protocol_whitelist"], option["-f"]) == ("file", "ogg")
    assert option["-codec_whitelist"] == "opus,libopus"
    assert command[at + 1].startswith("/")
    assert int(option["-max_alloc"]) <= 64 << 20
    # It also gets no more memory than that, whatever the file makes it ask for.
    greedy = desk.with_ear(eat=1 << 30, sleep=600)
    error = ask(greedy, "hear", data=as_text(ogg(5)))["error"]
    assert error["code"] == "ERR_VOICE_FILE"
    assert sys.platform != "darwin" or error["detail"] == "ffmpeg: it took too much memory"


@pytest.mark.skipif(ffmpeg() is None, reason="ffmpeg is not on this machine")
def test_a_sound_that_is_longer_than_it_says_is_refused(desk: Desk) -> None:
    worker = desk.with_ear()
    for length, code in ((59.5, ""), (70.0, "ERR_VOICE_LONG")):
        data = bytearray(m4a_with_sound(length))
        at = data.index(b"mvhd") + 4 + 12
        scale = struct.unpack_from(">I", data, at)[0]
        struct.pack_into(">I", data, at + 4, scale)
        answer = ask(worker, "hear", data=as_text(bytes(data)), from_channel=True)
        if code:
            assert answer["error"]["code"] == code
        else:
            # It says one second. The answer has the length of what was heard.
            assert answer["ok"]["seconds"] == pytest.approx(length, abs=0.2)
