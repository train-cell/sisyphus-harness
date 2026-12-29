"""The voice worker: what it hears and says, what it leaves behind (nothing), and what it does
without a model (§13, H9). The programs are stand-ins, so nothing here says how well a real one
understands."""

from __future__ import annotations

import base64
import hashlib
import http.server
import io
import json
import os
import signal
import sys
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from pathlib import Path
from typing import Any

import pytest
from harness_voice import programs
from harness_voice.convert import ffmpeg
from harness_voice.errors import VoiceFailure
from harness_voice.folder import SoundFolder
from harness_voice.models import Model
from harness_voice.sound import look
from harness_voice.speech import SystemVoice
from harness_voice.worker import VoiceWorker, main
from tests.harness_voice.voice_support import Desk, as_text, ask, m4a, mp3_with_sound, ogg, tone

MARK = b"\x11\x22\x33\x44\x55\x66"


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
    (ear,) = status["hearing"]
    assert (ear["name"], ear["missing"]) == ("whisper.cpp", "the model is not there")


@pytest.mark.parametrize(
    ("does", "code"),
    [
        ({"code": 3}, "ERR_VOICE_FAILED"),
        ({"say": "λέξη ", "times": 1_000_000}, "ERR_VOICE_FAILED"),
        ({"say": "[BLANK_AUDIO]"}, "ERR_VOICE_SILENT"),
    ],
)
def test_after_every_failure_the_sound_is_gone(desk: Desk, does: dict[str, Any], code: str) -> None:
    error = ask(desk.with_ear(**does), "hear", data=as_text(tone()))["error"]
    assert error["code"] == code
    assert "λέξη" not in error["detail"]
    assert desk.files() == []


def test_a_sound_that_cannot_be_removed_is_said_and_goes_at_the_next_start(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    worker = desk.with_ear()

    def refuse(*_: Any, **__: Any) -> None:
        raise PermissionError(1, "no")

    with monkeypatch.context() as patch:
        # stands in: a disk that does not let go of a file for one moment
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
        for op, members in (("status", {}), ("hear", {"data": as_text(tone())})):
            error = ask(desk.with_settings(**wrong), op, **members)["error"]
            assert error["code"] == "ERR_VOICE_SETTINGS", (wrong, op)


# Models that the owner names


def test_a_model_is_checked_when_its_digest_is_named(desk: Desk) -> None:
    desk.with_ear()
    good = hashlib.sha256(desk.model.read_bytes()).hexdigest()
    ear: dict[str, Any] = {"kind": "whisper.cpp", "model": {"path": str(desk.model)}}
    worker = desk.with_settings(hearing=[ear])
    assert ask(worker, "status")["ok"]["hearing"] == [
        {"name": "whisper.cpp", "missing": "", "license": "", "is_checked": False}
    ]
    ear["model"] |= {"sha256": good, "license": "MIT"}
    worker = desk.with_settings(hearing=[ear, {"kind": "mlx-whisper", "model": str(desk.model)}])
    assert ask(worker, "status")["ok"]["hearing"][0] == {
        "name": "whisper.cpp", "missing": "", "license": "MIT", "is_checked": True,
    }  # fmt: skip
    assert ask(worker, "hear", data=as_text(tone()))["ok"]["by"] == "whisper.cpp"
    # Another file stands there now. Nobody goes to the next program in silence.
    desk.model.write_text(json.dumps({"say": "κάτι άλλο"}))
    error = ask(worker, "hear", data=as_text(tone()))["error"]
    assert error["code"] == "ERR_VOICE_MODEL"
    assert "sha256" in ask(worker, "status")["ok"]["hearing"][0]["missing"]


def test_a_folder_has_a_digest_too_and_the_program_says_it(
    desk: Desk, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = desk.model.parent / "mlx"
    (folder / "sub").mkdir(parents=True)
    (folder / "sub" / "weights").write_bytes(b"1")
    (folder / "config.json").write_text("{}")
    assert main(["--digest", str(folder)]) == 0
    first = capsys.readouterr().out.strip()
    assert Model(str(folder), sha256=first).missing() == ""
    (folder / "sub" / "weights").rename(folder / "weights")
    with pytest.raises(VoiceFailure, match="ERR_VOICE_MODEL"):
        Model(str(folder), sha256=first).missing()
    assert main(["--digest", str(desk.model.parent / "none")]) == 1


def test_another_program_than_the_first_one_is_said(desk: Desk) -> None:
    desk.model.write_text(json.dumps({"say": "ναι"}))
    worker = desk.with_settings(
        hearing=[
            {"kind": "whisper.cpp", "model": "/nowhere/model.bin"},
            {"kind": "mlx-whisper", "model": str(desk.model)},
        ],
        speech=[
            {"kind": "piper", "voices": {"el": "/nowhere/el.onnx"}},
            {"kind": "piper", "voices": {"el": str(desk.model)}},
        ],
    )
    heard = ask(worker, "hear", data=as_text(tone()))["ok"]
    assert (heard["by"], heard["passed_over"]) == ("mlx-whisper", ["whisper.cpp"])
    said = ask(worker, "say", text="ναι", as_ogg=False)["ok"]
    assert (said["by"], said["passed_over"]) == ("piper", ["piper"])
    first = desk.with_ear()
    assert ask(first, "hear", data=as_text(tone()))["ok"]["passed_over"] == []


def test_a_recorder_that_was_cut_off_is_heard(desk: Desk) -> None:
    for size in (b"\0\0\0\0", b"\xff\xff\xff\xff"):
        sound = bytearray(tone(2.0))
        sound[40:44] = size
        ok = ask(desk.with_ear(), "hear", data=as_text(bytes(sound)))["ok"]
        assert (ok["seconds"], desk.called["sound"][2]) == (2.0, 32_000)


def test_a_home_with_a_short_name_works(desk: Desk, monkeypatch: pytest.MonkeyPatch) -> None:
    desk.with_ear()
    monkeypatch.chdir(desk.home.parent)
    assert ask(VoiceWorker(Path("home")), "hear", data=as_text(tone()))["ok"]


@pytest.mark.parametrize("settings", ['{"hearing": 5}', '{"hearing": [{"kind": "ear"}]}', "{"])
def test_a_wrong_settings_file_is_named_in_each_answer_until_it_is_right(
    desk: Desk, settings: str
) -> None:
    place = desk.home / "config" / "voice.json"
    place.write_text(settings)
    worker = VoiceWorker(desk.home)
    for op, members in (
        ("status", {}),
        ("hear", {"data": as_text(tone())}),
        ("say", {"text": "x"}),
    ):
        error = ask(worker, op, **members)["error"]
        assert error["code"] == "ERR_VOICE_SETTINGS"
        assert "config/voice.json" in error["text_el"]
        assert "config/voice.json" in error["text_en"]
    # Put right, and the program that is there already works with it.
    place.write_text(json.dumps({"speech": []}))
    assert ask(worker, "status")["ok"]["speech"] == []


def test_a_line_that_is_too_long_gets_one_answer(
    desk: Desk, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("harness_voice.worker.LINE", 100)
    lines = [json.dumps({"id": "1", "op": "hear", "data": "A" * 950}), '{"id": "2", "op": "x"}']
    # stands in: the input of a program of its own, so that its signals can be looked at from here.
    monkeypatch.setattr("sys.stdin", io.StringIO("\n".join(lines)))
    before = [signal.getsignal(number) for number in (signal.SIGTERM, signal.SIGINT)]
    assert main(["--app-home", str(desk.home)]) == 0
    assert [signal.getsignal(number) for number in (signal.SIGTERM, signal.SIGINT)] == before
    answers = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [(one["id"], one["error"]["code"]) for one in answers] == [
        (None, "ERR_VOICE_REQUEST"), ("2", "ERR_VOICE_REQUEST"),
    ]  # fmt: skip


# A server on this machine


@pytest.fixture
def server() -> Iterator[tuple[int, list[bytes], dict[str, Any]]]:
    got: list[bytes] = []
    does: dict[str, Any] = {"status": 200, "body": json.dumps({"text": "Run the tests"}).encode()}

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            got.append(self.rfile.read(int(self.headers["Content-Length"])))
            if "drip" in does:
                # One sign after the other, so that every single wait is a short one.
                with suppress(OSError):
                    while not does["drip"].wait(0.05):
                        self.wfile.write(b"H")
                        self.wfile.flush()
                return
            self.send_response(does["status"])
            if does["status"] == 302:
                self.send_header("Location", "http://127.0.0.1:1/elsewhere")
            self.send_header("Content-Length", str(len(does["body"])))
            self.end_headers()
            self.wfile.write(does["body"])

        def log_message(self, format: str, *args: Any) -> None:
            return

    class Quiet(http.server.ThreadingHTTPServer):
        def handle_error(self, request: Any, client_address: Any) -> None:
            return  # intentionally ignored: the worker leaves an answer that is too long

    with Quiet(("127.0.0.1", 0), Answer) as served:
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


def test_a_server_that_never_ends_its_answer_has_a_deadline(
    desk: Desk, server: tuple[int, list[bytes], dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    port, _, does = server
    does["drip"] = threading.Event()
    settings = {"kind": "server", "url": f"http://127.0.0.1:{port}", "model": "m"}
    worker = desk.with_settings(hearing=[settings])
    monkeypatch.setattr("harness_voice.worker.HEAR_SECONDS", 1.0)
    with ThreadPoolExecutor(1) as pool:
        asked = pool.submit(ask, worker, "hear", data=as_text(tone()))
        try:
            assert asked.result(timeout=30)["error"]["code"] == "ERR_VOICE_FAILED"
        finally:
            does["drip"].set()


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


def test_the_system_voice_gets_words_and_no_commands_in_the_voice_of_the_language(
    desk: Desk, tmp_path: Path
) -> None:
    kept = tmp_path / "kept.json"
    # stands in: `say` of macOS, which other systems do not have. It writes down what it was asked.
    stand_in = tmp_path / "say"
    stand_in.write_text(
        f"#!{sys.executable}\n"
        "import json, pathlib, sys, wave\n"
        "words = sys.argv[1:]\n"
        "text = pathlib.Path(words[words.index('-f') + 1]).read_text(encoding='utf-8')\n"
        f"pathlib.Path({str(kept)!r}).write_text(json.dumps([words, text]))\n"
        "with wave.open(words[words.index('-o') + 1], 'wb') as file:\n"
        "    file.setparams((1, 2, 22050, 0, 'NONE', ''))\n"
        "    file.writeframes(bytes(44100))\n"
    )
    stand_in.chmod(0o700)
    for language, voice in (("el", "Melina"), ("en", "Samantha")):
        out = tmp_path / f"{language}.wav"
        text = "Πέρασαν [[slnc 5000]] όλα [[volm 0]]."
        SystemVoice(program=str(stand_in)).say(text, language, out, 20.0)
        words, said = json.loads(kept.read_text())
        assert words[words.index("-v") + 1] == voice
        assert "[" not in said and "]" not in said
        assert said.split() == ["Πέρασαν", "slnc", "5000", "όλα", "volm", "0", "."]
        assert not any("Πέρασαν" in word for word in words)
        assert look(out.read_bytes(), 60).seconds == pytest.approx(1.0)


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


@pytest.mark.skipif(ffmpeg() is None, reason="ffmpeg is not on this machine")
def test_an_mp3_is_heard_with_its_title_and_with_a_picture_in_it(desk: Desk) -> None:
    cover = ("-f", "lavfi", "-i", "color=red:s=16x16:r=1:d=1", "-map", "0:a", "-map", "1:v",
             "-c:v", "png", "-disposition:v", "attached_pic")  # fmt: skip
    for words in ((), cover):
        data = mp3_with_sound(3.0, *words)
        assert (look(data, 60).form, b"APIC" in data) == ("mp3", words != ())
        heard = ask(desk.with_ear(), "hear", data=as_text(data))["ok"]
        assert heard["text"] == "Φτιάξε το bug"
        assert heard["seconds"] == pytest.approx(3.0, abs=0.2)
        assert desk.called["sound"][:2] == [1, 16_000]
    assert desk.files() == []
