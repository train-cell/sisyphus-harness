"""Text to speech, always into a file. Nothing here plays a sound."""

from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from harness_voice import programs
from harness_voice.errors import VoiceFailure
from harness_voice.hearing import program_missing
from harness_voice.language import Language
from harness_voice.models import Model


class Voice(Protocol):
    @property
    def name(self) -> str: ...

    def missing(self, language: Language) -> str:
        """What is not there for this language, or "" when it can work."""
        ...

    def models(self) -> list[Model]:
        """What the owner has named, with its license and digest."""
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


def _without_commands(text: str) -> str:
    """`say` obeys what stands in double brackets, for example `[[slnc 5000]]`. An answer can hold a
    text of somebody else, and that one gives no commands."""
    return text.replace("[", " ").replace("]", " ")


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

    def models(self) -> list[Model]:
        return []

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        command = [
            self.program, "-v", self.voices[language], "-o", str(out), "--file-format=WAVE",
            "--data-format=LEI16@22050", "-f", str(_text_file(out, _without_commands(text))),
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)


@dataclass(frozen=True, slots=True)
class Piper:
    """Piper with a voice file (`*.onnx`) for each language."""

    voices: dict[Language, Model]
    program: str = "piper"
    name: str = "piper"

    def missing(self, language: Language) -> str:
        if language not in self.voices:
            return f"no voice is named for {language}"
        return program_missing(self.program) or self.voices[language].missing()

    def models(self) -> list[Model]:
        return list(self.voices.values())

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        command = [
            found, "--model", self.voices[language].path, "--output-file", str(out),
            "--input-file", str(_text_file(out, text)),
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)


@dataclass(frozen=True, slots=True)
class Kokoro:
    """Kokoro (`kokoro-tts`) with its model and its voices. It has no Greek voice."""

    model: Model
    voices_file: Model
    voice: str = "af_heart"
    program: str = "kokoro-tts"
    name: str = "kokoro"

    def missing(self, language: Language) -> str:
        if language != "en":
            return "kokoro has no Greek voice"
        return program_missing(self.program) or self.model.missing() or self.voices_file.missing()

    def models(self) -> list[Model]:
        return [self.model, self.voices_file]

    def say(self, text: str, language: Language, out: Path, seconds: float) -> None:
        found = shutil.which(self.program, path=programs.SEARCH) or self.program
        command = [
            found, str(_text_file(out, text)), str(out), "--voice", self.voice, "--lang", "en-us",
            "--model", self.model.path, "--voices", self.voices_file.path,
        ]  # fmt: skip
        _made(self.name, programs.run(command, out.parent, seconds), out)
