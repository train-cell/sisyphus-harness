"""Text to speech, always into a file. Nothing here plays a sound."""

from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from harness_voice import programs
from harness_voice.errors import VoiceFailure
from harness_voice.language import Language


class Voice(Protocol):
    @property
    def name(self) -> str: ...

    def missing(self, language: Language) -> str:
        """What is not there for this language, or "" when it can work."""
        ...

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        """Writes a WAV file."""
        ...


def _made(name: str, done: programs.Ran, out: Path) -> None:
    if done.stopped or done.code != 0 or not out.is_file() or out.stat().st_size < 100:
        why = done.stopped or f"exit code {done.code}"
        raise VoiceFailure("ERR_SPEECH_FAILED", f"{name}: {why}")


def _text_file(out: Path, text: str) -> Path:
    """The words go through a file: a command line can be read by every program of the machine."""
    place = out.with_name("text.txt")
    place.write_text(text, encoding="utf-8")
    return place


@dataclass(frozen=True, slots=True)
class SystemVoice:
    """The voices of macOS (`say`)."""

    voices: dict[Language, str] = field(default_factory=lambda: {"el": "Melina", "en": "Samantha"})
    program: str = "/usr/bin/say"
    name: str = "system voice"

    def missing(self, language: Language) -> str:
        if not Path(self.program).is_file():
            return "this system has no program for it"
        return "" if self.voices.get(language) else f"no voice is named for {language}"

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        command = [
            self.program, "-v", self.voices[language], "-o", str(out), "--file-format=WAVE",
            "--data-format=LEI16@22050", "-f", str(_text_file(out, text)),
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)


@dataclass(frozen=True, slots=True)
class Piper:
    """Piper with a voice file (`*.onnx`) for each language."""

    voices: dict[Language, str]
    program: str = "piper"
    name: str = "piper"

    def missing(self, language: Language) -> str:
        if shutil.which(self.program, path=programs.SEARCH) is None:
            return "the program piper is not there"
        voice = self.voices.get(language, "")
        return "" if voice and Path(voice).is_file() else f"no voice is there for {language}"

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        command = [
            found, "--model", self.voices[language], "--output-file", str(out),
            "--input-file", str(_text_file(out, text)),
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)


@dataclass(frozen=True, slots=True)
class Kokoro:
    """Kokoro (`kokoro-tts`) with its model and its voices. It has no Greek voice."""

    model: str
    voices_file: str
    voice: str = "af_heart"
    program: str = "kokoro-tts"
    name: str = "kokoro"

    def missing(self, language: Language) -> str:
        if language != "en":
            return "kokoro has no Greek voice"
        if shutil.which(self.program, path=programs.SEARCH) is None:
            return "the program kokoro-tts is not there"
        there = Path(self.model).is_file() and Path(self.voices_file).is_file()
        return "" if there else "the model is not there"

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        command = [
            found, str(_text_file(out, text)), str(out), "--voice", self.voice, "--lang", "en-us",
            "--model", self.model, "--voices", self.voices_file,
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)
