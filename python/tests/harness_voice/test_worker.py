"""The voice worker: what it hears and says, what it leaves behind (nothing), and what it does
without a model (§13, H9). The programs are stand-ins, so nothing here says how well a real one
understands."""

from __future__ import annotations

import base64
import http.server
import json
import os
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from harness_voice import programs
from harness_voice.convert import ffmpeg
from harness_voice.folder import SoundFolder
from harness_voice.sound import look
from harness_voice.worker import VoiceWorker
from tests.harness_voice.voice_support import STAND_IN, Desk, as_text, ask, m4a, ogg, tone

MARK = b"\x11\x22\x33\x44\x55\x66"


@pytest.fixture
def desk(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Desk:
    for name in ("hearing.WhisperCpp", "hearing.MlxWhisper", "speech.Piper"):
        kind, cls = name.split(".")
        module = __import__(f"harness_voice.{kind}", fromlist=[cls])
        original = getattr(module, cls).__init__

        def made(self: Any, *args: Any, _original: Any = original, **more: Any) -> None:
            _original(self, *args, **{"program": STAND_IN, **more})

        monkeypatch.setattr(getattr(module, cls), "__init__", made)
    return Desk(tmp_path)


@pytest.mark.parametrize("kind", ["whisper.cpp", "mlx-whisper"])
def test_a_message_is_heard_and_its_sound_is_gone(desk: Desk, kind: str) -> None:
    worker = desk.with_ear(kind)
    sound = tone(1.0, rate=44_100, channels=2) + MARK
    answer = ask(worker, "hear", data=as_text(sound), from_channel=True)
    ok = answer["ok"]
    assert (ok["text"], ok["language"], ok["seconds"]) == ("Φτιάξε το bug", "el", 1.0)
    assert ok["by"] == kind
    # The program got one channel with 16,000 samples a second, in a folder that is gone now.
    channels, rate, frames = desk.called["sound"]
    assert (channels, rate) == (1, 16_000)
    assert abs(frames - 16_000) < 20
    assert not Path(desk.called["folder"]).exists()
    assert desk.files() == []


def test_a_program_gets_a_clean_environment_and_no_shell(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MY_API_KEY", "x")
    ask(desk.with_ear(), "hear", data=as_text(tone()))
    seen = desk.called["environment"]
    assert "MY_API_KEY" not in seen
    assert seen["HOME"] == desk.called["folder"]
    assert (seen["HF_HUB_OFFLINE"], seen["PATH"]) == ("1", programs.SEARCH)


def test_a_file_is_read_and_stays_and_a_link_is_not_followed(desk: Desk, tmp_path: Path) -> None:
    worker = desk.with_ear()
    place = tmp_path / "μήνυμα; rm -rf x.wav"
    place.write_bytes(tone())
    assert ask(worker, "hear", path=str(place))["ok"]["text"] == "Φτιάξε το bug"
    assert place.is_file()
    link = tmp_path / "link.wav"
    link.symlink_to(place)
    pipe = tmp_path / "pipe.wav"
    os.mkfifo(pipe)
    for wrong in (link, pipe, tmp_path, tmp_path / "none.wav"):
        assert ask(worker, "hear", path=str(wrong))["error"]["code"] == "ERR_VOICE_FILE", wrong


def test_without_a_program_or_a_model_the_person_is_asked_to_write(desk: Desk) -> None:
    for worker in (
        VoiceWorker(desk.home),
        desk.with_settings(hearing=[{"kind": "whisper.cpp", "model": "/nowhere/model.bin"}]),
    ):
        error = ask(worker, "hear", data=as_text(tone()))["error"]
        assert error["code"] == "ERR_VOICE_NONE"
        assert error["text_el"].endswith("Γράψε το μήνυμα.")
        assert error["text_en"].endswith("Please write the message.")
        assert desk.files() == []
    status = ask(worker, "status")["ok"]
    assert status["hearing"] == [{"name": "whisper.cpp", "missing": "the model is not there"}]


@pytest.mark.parametrize(
    ("does", "code"),
    [
        ({"code": 3}, "ERR_VOICE_FAILED"),
        ({"sleep": 30, "child": True}, "ERR_VOICE_FAILED"),
        ({"say": "λέξη ", "times": 1_000_000}, "ERR_VOICE_FAILED"),
        ({"say": "[BLANK_AUDIO]"}, "ERR_VOICE_SILENT"),
    ],
)
def test_after_every_failure_the_sound_is_gone_and_nothing_runs_on(
    desk: Desk, monkeypatch: pytest.MonkeyPatch, does: dict[str, Any], code: str
) -> None:
    monkeypatch.setattr("harness_voice.worker.HEAR_SECONDS", 1.5)
    error = ask(desk.with_ear(**does), "hear", data=as_text(tone()))["error"]
    assert error["code"] == code
    assert "λέξη" not in error["detail"]
    assert desk.files() == []
    child = desk.model.with_name("child")
    if child.exists():
        with pytest.raises(ProcessLookupError):
            for _ in range(100):
                os.kill(int(child.read_text()), 0)
                time.sleep(0.02)


def test_a_worker_that_is_ended_or_killed_leaves_no_sound(desk: Desk) -> None:
    desk.with_ear(sleep=20)
    root = desk.home / "plugins" / "voice" / "tmp"
    program = [sys.executable, "-c", (
        "import sys\nfrom harness_voice import hearing\nfrom harness_voice.worker import main\n"
        f"hearing.WhisperCpp.__init__.__defaults__ = ({STAND_IN!r}, 'whisper.cpp')\n"
        "sys.exit(main())\n"
    ), "--app-home", str(desk.home)]  # fmt: skip
    for number in (signal.SIGTERM, signal.SIGKILL):
        worker = subprocess.Popen(
            program, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True
        )
        assert worker.stdin is not None
        line = json.dumps({"id": "1", "op": "hear", "data": as_text(tone() + MARK)})
        worker.stdin.write(line + "\n")
        worker.stdin.flush()
        limit = time.monotonic() + 20
        while not list(root.glob("work-*/voice.wav")):
            assert time.monotonic() < limit, "the work has not begun"
            time.sleep(0.02)
        assert root.stat().st_mode & 0o777 == 0o700
        # Another worker begins meanwhile and lets this work alone.
        assert SoundFolder(desk.home).sweep() == 0
        worker.send_signal(number)
        worker.communicate(timeout=20)
        if number == signal.SIGTERM:
            assert desk.files() == []
        else:
            assert desk.files() != []
            VoiceWorker(desk.home)
            assert desk.files() == []
    held = [path for path in desk.home.rglob("*") if path.is_file() and MARK in path.read_bytes()]
    assert held == []


def test_a_sound_that_cannot_be_removed_is_said_and_goes_at_the_next_start(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker = desk.with_ear()

    def refuse(*_: Any, **__: Any) -> None:
        raise PermissionError(1, "no")

    with monkeypatch.context() as patch:
        patch.setattr("os.unlink", refuse)
        error = ask(worker, "hear", data=as_text(tone()))["error"]
    assert (error["code"], error["detail"]) == ("ERR_VOICE_KEPT", "PermissionError")
    assert "plugins/voice/tmp" in error["text_el"]
    assert desk.files() != []
    VoiceWorker(desk.home)
    assert desk.files() == []


def test_work_and_sweeping_at_the_same_time_do_not_disturb_each_other(desk: Desk) -> None:
    folder = SoundFolder(desk.home)

    def many(_: int) -> None:
        for _ in range(60):
            with folder.work() as place:
                (place / "voice.wav").write_bytes(MARK)
                folder.sweep()
                assert (place / "voice.wav").read_bytes() == MARK

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(many, range(6)))
    assert desk.files() == []


def test_wrong_requests_are_answered_and_the_next_one_works(desk: Desk) -> None:
    worker = desk.with_ear()
    sound = as_text(tone())
    wrong: list[dict[str, Any]] = [
        {"id": 1, "op": "status"}, {"id": "1", "op": "dance"}, {"op": "hear"},
        {"id": "1", "op": "hear"}, {"id": "1", "op": "hear", "data": sound, "path": "/x"},
        {"id": "1", "op": "hear", "data": "§§"}, {"id": "1", "op": "hear", "data": 5},
        {"id": "1", "op": "say"}, {"id": "1", "op": "hear", "data": sound, "shell": "x"},
    ]  # fmt: skip
    for line in ("", "x", "[]", "[" * 100_000, *map(json.dumps, wrong)):
        assert worker.answer(line)["error"]["code"] == "ERR_VOICE_REQUEST", line[:60]
    for data, code in ((ogg(61), "ERR_VOICE_LONG"), (b"no sound", "ERR_VOICE_FILE")):
        error = ask(worker, "hear", data=as_text(data), from_channel=True)["error"]
        assert error["code"] == code
    assert ask(worker, "hear", data=sound)["ok"]["by"] == "whisper.cpp"


def test_settings_that_are_not_right_are_refused(desk: Desk) -> None:
    for wrong in (
        {"hearing": [{"kind": "cloud"}]}, {"hearing": [{"kind": "whisper.cpp", "model": 5}]},
        {"hearing": [{"kind": "server", "url": "http://example.org:80", "model": "m"}]},
        {"speech": [{"kind": "piper", "voices": {"fr": "x"}}]}, {"hearing": {}, "speech": 3},
        {"hearing": [{"kind": "whisper.cpp", "model": "/x", "program": "/bin/sh"}]},
    ):  # fmt: skip
        with pytest.raises(Exception, match="ERR_VOICE_REQUEST"):
            desk.with_settings(**wrong)


# A server on this machine


@pytest.fixture
def server() -> Iterator[tuple[int, list[bytes], dict[str, Any]]]:
    got: list[bytes] = []
    does: dict[str, Any] = {"status": 200, "body": json.dumps({"text": "Run the tests"}).encode()}

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            got.append(self.rfile.read(int(self.headers["Content-Length"])))
            self.send_response(does["status"])
            if does["status"] == 302:
                self.send_header("Location", "http://127.0.0.1:1/elsewhere")
            self.send_header("Content-Length", str(len(does["body"])))
            self.end_headers()
            self.wfile.write(does["body"])

        def log_message(self, format: str, *args: Any) -> None:
            return

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Answer) as served:
        thread = threading.Thread(target=served.serve_forever)
        thread.start()
        yield served.server_address[1], got, does
        served.shutdown()
        thread.join()


def test_a_local_server_hears_and_a_redirect_leads_nowhere(
    desk: Desk, server: tuple[int, list[bytes], dict[str, Any]]
) -> None:
    port, got, does = server
    settings = {"kind": "server", "url": f"http://127.0.0.1:{port}", "model": "whisper-small"}
    worker = desk.with_settings(hearing=[settings])
    ok = ask(worker, "hear", data=as_text(tone()))["ok"]
    assert (ok["text"], ok["language"], ok["by"]) == ("Run the tests", "en", "local server")
    assert b"whisper-small" in got[0]
    assert b"RIFF" in got[0]
    bad = [
        (302, b""),
        (500, b"{}"),
        (200, b"no json"),
        (200, b'{"text": 5}'),
        (200, bytes(1 << 21)),
    ]
    for status, body in bad:
        does.update(status=status, body=body)
        assert ask(worker, "hear", data=as_text(tone()))["error"]["code"] == "ERR_VOICE_FAILED"
    assert desk.files() == []


# Speaking


def test_an_answer_is_said_into_a_file_and_the_words_are_on_no_command_line(desk: Desk) -> None:
    desk.model.write_text(json.dumps({}))
    voices = {"el": str(desk.model)}
    worker = desk.with_settings(speech=[{"kind": "piper", "voices": voices}])
    ok = ask(worker, "say", text="Τα τεστ πέρασαν.\n```\nx = 1\n```", as_ogg=False)["ok"]
    assert (ok["form"], ok["language"], ok["by"]) == ("wav", "el", "piper")
    assert ok["words"] == "Τα τεστ πέρασαν. Ο κώδικας είναι στο κείμενο."
    assert look(base64.b64decode(ok["data"]), 60).seconds == pytest.approx(1.0)
    assert desk.called["text"] == ok["words"]
    assert not any("τεστ" in word for word in desk.called["words"])
    assert desk.files() == []
    # There is no English voice, so the answer stays text.
    error = ask(worker, "say", text="All tests passed.")["error"]
    assert error["code"] == "ERR_SPEECH_NONE"
    assert error["text_en"].endswith("The answer stays text.")


@pytest.mark.skipif(ffmpeg() is None, reason="ffmpeg is not on this machine")
def test_the_forms_of_messengers_are_read_and_written_with_ffmpeg(desk: Desk) -> None:
    desk.model.write_text(json.dumps({"say": "ναι"}))
    worker = desk.with_settings(
        speech=[{"kind": "piper", "voices": {"el": str(desk.model)}}],
        hearing=[{"kind": "whisper.cpp", "model": str(desk.model)}],
    )
    said = ask(worker, "say", text="Έτοιμο.")["ok"]
    assert said["form"] == "ogg"
    data = base64.b64decode(said["data"])
    sound = look(data, 60)
    assert sound.form == "ogg"
    assert sound.seconds == pytest.approx(1.0, abs=0.05)
    heard = ask(worker, "hear", data=said["data"], from_channel=True)["ok"]
    assert heard["text"] == "ναι"
    assert desk.called["sound"][:2] == [1, 16_000]
    # The frame is right and there is no sound in it.
    for empty in (ogg(5), m4a(5)):
        error = ask(worker, "hear", data=as_text(empty))["error"]
        assert error["code"] == "ERR_VOICE_FILE"
    assert desk.files() == []
