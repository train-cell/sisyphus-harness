"""Sounds that are made here and not recorded, and a program that stands in for the real ones."""

from __future__ import annotations

import base64
import io
import json
import math
import struct
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Any

from harness_voice.convert import ffmpeg
from harness_voice.worker import Json, VoiceWorker

STAND_IN = str(Path(__file__).with_name("stand_in.py"))
PYTHON_FOLDER = Path(__file__).resolve().parents[2]


def tone(seconds: float = 1.0, *, rate: int = 16_000, channels: int = 1, width: int = 2) -> bytes:
    """A WAV file with a hum."""
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(channels)
        file.setsampwidth(width)
        file.setframerate(rate)
        frames = bytearray()
        for at in range(int(seconds * rate)):
            value = int(9000 * math.sin(at * 2 * math.pi * 220 / rate))
            frames += (
                value.to_bytes(width, "little", signed=True) * channels
                if width == 2
                else (bytes([128] * width * channels))
            )
        file.writeframes(bytes(frames))
    return out.getvalue()


def ogg(seconds: float, *, serial: int = 7, name: bytes = b"OpusHead") -> bytes:
    """The frame of an Ogg file with Opus. There is no real sound in it."""

    def page(position: int, number: int, body: bytes, stream: int = serial) -> bytes:
        parts = bytes([255] * (len(body) // 255) + [len(body) % 255])
        kind = 2 if number == 0 else 0
        head = b"OggS\0" + bytes([kind]) + struct.pack("<qIII", position, stream, number, 0)
        return head + bytes([len(parts)]) + parts + body

    first = name + bytes([1, 1]) + struct.pack("<HIhB", 312, 48_000, 0, 0)
    last = int(seconds * 48_000) + 312
    return page(0, 0, first) + page(0, 1, b"OpusTags" + bytes(20)) + page(last, 2, bytes(700))


def m4a(seconds: float, *, kind: bytes = b"soun", is_long: bool = False) -> bytes:
    def box(name: bytes, body: bytes) -> bytes:
        return struct.pack(">I4s", len(body) + 8, name) + body

    if is_long:
        header = b"\1\0\0\0" + struct.pack(">QQIQ", 0, 0, 1000, int(seconds * 1000)) + bytes(80)
    else:
        header = bytes(4) + struct.pack(">IIII", 0, 0, 1000, int(seconds * 1000)) + bytes(80)
    track = box(b"trak", box(b"mdia", box(b"hdlr", bytes(8) + kind + bytes(12))))
    return (
        box(b"ftyp", b"M4A \0\0\0\0")
        + box(b"mdat", bytes(100))
        + box(b"moov", box(b"mvhd", header) + track)
    )


def mp3(seconds: float, *, title: bytes = b"") -> bytes:
    """Frames of 128 kbit and 44,100 samples a second, with nothing in them."""
    frame = b"\xff\xfb\x90\x00" + bytes(413)
    count = round(seconds * 44_100 / 1152)
    size = len(title)
    sizes = bytes((size >> 21 & 127, size >> 14 & 127, size >> 7 & 127, size & 127))
    return (b"ID3\x04\x00\x00" + sizes + title if title else b"") + frame * count


def mp3_with_sound(seconds: float, *words: str) -> bytes:
    """A real MP3 file with a hum, made with ffmpeg."""
    with tempfile.TemporaryDirectory(prefix="voice-test-") as folder:
        place = Path(folder, "hum.mp3")
        subprocess.run(
            [str(ffmpeg()), "-loglevel", "error", "-f", "lavfi", "-i", f"sine=440:d={seconds}",
             *words, "-c:a", "libmp3lame", "-b:a", "48k", "-metadata", "title=Μια κουβέντα",
             str(place)],
            check=True, stdin=subprocess.DEVNULL,
        )  # fmt: skip
        return place.read_bytes()


def m4a_with_sound(seconds: float) -> bytes:
    """A real M4A file with a hum, made with ffmpeg."""
    with tempfile.TemporaryDirectory(prefix="voice-test-") as folder:
        place = Path(folder, "hum.m4a")
        subprocess.run(
            [str(ffmpeg()), "-loglevel", "error", "-f", "lavfi", "-i", f"sine=440:d={seconds}",
             "-c:a", "aac", "-b:a", "24k", str(place)],
            check=True, stdin=subprocess.DEVNULL,
        )  # fmt: skip
        return place.read_bytes()


class Desk:
    """A voice worker with a home of its own, and the stand-in as its program."""

    def __init__(self, root: Path) -> None:
        self.home = root / "home"
        (self.home / "config").mkdir(parents=True)
        self.model = root / "models" / "model.json"
        self.model.parent.mkdir()

    def with_ear(self, kind: str = "whisper.cpp", **does: Any) -> VoiceWorker:
        self.model.write_text(json.dumps({"say": "Φτιάξε το bug", **does}, ensure_ascii=False))
        return self.with_settings(hearing=[{"kind": kind, "model": str(self.model)}])

    def with_settings(self, **settings: Any) -> VoiceWorker:
        (self.home / "config" / "voice.json").write_text(json.dumps(settings))
        return VoiceWorker(self.home)

    @property
    def called(self) -> Json:
        seen: Json = json.loads(self.model.with_name("called.json").read_text())
        return seen

    def files(self) -> list[Path]:
        return [
            path for path in self.home.rglob("*") if path.is_file() and path.name != "voice.json"
        ]


def ask(worker: VoiceWorker, op: str, **members: Any) -> Json:
    return worker.answer(json.dumps({"id": "1", "op": op, **members}))


def as_text(data: bytes) -> str:
    return base64.b64encode(data).decode()
