"""Speech to text. Every adapter uses a program and a model that the owner has installed. Nothing is
downloaded, and no model is started that is not named in the settings."""

from __future__ import annotations

import http.client
import json
import re
import secrets
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol
from urllib.parse import urlsplit

from harness_voice import programs
from harness_voice.errors import VoiceFailure

LOOPBACK: Final = frozenset({"127.0.0.1", "::1"})
ANSWER: Final = 1 << 20
# Whisper writes such marks for what is no speech.
_NOISE: Final = re.compile(r"[\[(][^\])]{0,40}[\])]|♪+")


class Transcriber(Protocol):
    @property
    def name(self) -> str: ...

    def missing(self) -> str:
        """What is not there, or "" when it can work. This starts nothing and changes nothing."""
        ...

    def hear(self, wav: Path, folder: Path, seconds: float) -> str:
        """The words in a WAV with one channel and 16,000 samples a second."""
        ...


def words_of(text: str) -> str:
    """The text without marks for noise. The words stay as they were heard, in every language."""
    text = " ".join(_NOISE.sub(" ", text).split())
    if not any(letter.isalnum() for letter in text):
        raise VoiceFailure("ERR_VOICE_SILENT", "no words")
    return text


def _file(path: str) -> str:
    place = Path(path)
    return "" if place.is_absolute() and place.exists() else "the model is not there"


@dataclass(frozen=True, slots=True)
class WhisperCpp:
    """whisper.cpp with a model file (`ggml-*.bin`)."""

    model: str
    program: str = "whisper-cli"
    name: str = "whisper.cpp"

    def missing(self) -> str:
        if shutil.which(self.program, path=programs.SEARCH) is None:
            return "the program whisper-cli is not there"
        return _file(self.model)

    def hear(self, wav: Path, folder: Path, seconds: float) -> str:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        done = programs.run(
            [found, "-m", self.model, "-f", str(wav), "-l", "auto", "-nt", "-np"], folder, seconds
        )
        return _said(self.name, done)


@dataclass(frozen=True, slots=True)
class MlxWhisper:
    """MLX-Whisper with a model folder."""

    model: str
    program: str = "mlx_whisper"
    name: str = "mlx-whisper"

    def missing(self) -> str:
        if shutil.which(self.program, path=programs.SEARCH) is None:
            return "the program mlx_whisper is not there"
        return _file(self.model)

    def hear(self, wav: Path, folder: Path, seconds: float) -> str:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        done = programs.run(
            [found, str(wav), "--model", self.model, "--output-dir", str(folder),
             "--output-name", "heard", "--output-format", "txt", "--verbose", "False"],
            folder, seconds,
        )  # fmt: skip
        _said(self.name, done)
        heard = folder / "heard.txt"
        if not heard.is_file():
            raise VoiceFailure("ERR_VOICE_FAILED", f"{self.name} wrote nothing")
        return heard.read_text(encoding="utf-8", errors="replace")


def _said(name: str, done: programs.Ran) -> str:
    if done.stopped or done.code != 0:
        raise VoiceFailure(
            "ERR_VOICE_FAILED", f"{name}: {done.stopped or f'exit code {done.code}'}"
        )
    return done.out


@dataclass(frozen=True, slots=True)
class LocalServer:
    """A server on this machine that speaks the `/v1/audio/transcriptions` of OpenAI. It gets no
    password, and an address of another machine is refused."""

    url: str
    model: str
    name: str = "local server"

    def __post_init__(self) -> None:
        parts = urlsplit(self.url)
        if (
            parts.scheme != "http"
            or parts.hostname not in LOOPBACK
            or parts.username
            or not parts.port
        ):
            raise VoiceFailure("ERR_VOICE_REQUEST", "the server is http on 127.0.0.1 with a port")

    def _connect(self, seconds: float) -> http.client.HTTPConnection:
        parts = urlsplit(self.url)
        return http.client.HTTPConnection(str(parts.hostname), parts.port, timeout=seconds)

    def missing(self) -> str:
        connection = self._connect(2.0)
        try:
            connection.connect()
        except OSError:
            return "the server does not answer"
        finally:
            connection.close()
        return ""

    def hear(self, wav: Path, folder: Path, seconds: float) -> str:
        line = secrets.token_hex(16)
        fields = {"model": self.model, "response_format": "json"}
        body = b"".join(
            f'--{line}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
            for name, value in fields.items()
        )
        body += (
            f'--{line}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\n'
            "Content-Type: audio/wav\r\n\r\n"
        ).encode() + wav.read_bytes()
        body += f"\r\n--{line}--\r\n".encode()
        connection = self._connect(seconds)
        try:
            path = urlsplit(self.url).path.rstrip("/") + "/v1/audio/transcriptions"
            head = {"Content-Type": f"multipart/form-data; boundary={line}"}
            connection.request("POST", path, body, head)
            answer = connection.getresponse()
            data = answer.read(ANSWER + 1)
            # A redirect could lead to another machine, so only an answer from here counts.
            if answer.status != 200 or len(data) > ANSWER:
                raise VoiceFailure("ERR_VOICE_FAILED", f"the server said {answer.status}")
            said = json.loads(data)
        except (OSError, http.client.HTTPException, ValueError) as problem:
            raise VoiceFailure(
                "ERR_VOICE_FAILED", f"the server: {type(problem).__name__}"
            ) from None
        finally:
            connection.close()
        if not isinstance(said, dict) or not isinstance(said.get("text"), str):
            raise VoiceFailure("ERR_VOICE_FAILED", "the server gave no text")
        return str(said["text"])
