"""The system voice (`python/harness_voice/speech.py`). A stand-in takes the place of `say`, a
program of the system: it keeps what it was given and writes a sound of one second."""

from __future__ import annotations

import json
import wave
from pathlib import Path

import pytest
from harness_voice.errors import VoiceFailure
from harness_voice.language import Language
from harness_voice.speech import SystemVoice

SAY = """#!/usr/bin/env python3.12
import json, sys, wave
from pathlib import Path

words = sys.argv[1:]
text = Path(words[words.index("-f") + 1]).read_text(encoding="utf-8")
out = Path(words[words.index("-o") + 1])
out.with_name("called.json").write_text(json.dumps({"words": words, "text": text}))
if "αποτυχία" not in text:
    with wave.open(str(out), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(22050)
        file.writeframes(b"\\1\\0" * 22050)
"""


@pytest.fixture
def voice(tmp_path: Path) -> SystemVoice:
    program = tmp_path / "say"
    program.write_text(SAY, encoding="utf-8")
    program.chmod(0o755)
    return SystemVoice(program=str(program))


def said(folder: Path) -> tuple[list[str], str]:
    called = json.loads((folder / "called.json").read_text(encoding="utf-8"))
    return called["words"], called["text"]


@pytest.mark.parametrize(
    ("language", "name", "text"),
    [("el", "Melina", "Το τεστ πέρασε."), ("en", "Samantha", "The test has passed.")],
)
def test_each_language_has_its_voice_and_the_words_are_on_no_command_line(
    voice: SystemVoice, tmp_path: Path, language: Language, name: str, text: str
) -> None:
    out = tmp_path / "answer.wav"
    voice.say(text, language, out, 60)
    words, heard = said(tmp_path)
    assert words[words.index("-v") + 1] == name
    assert heard == text
    assert not any(text in word for word in words)
    # The page and the messenger take a WAV file of this form and nothing else that `say` can write.
    assert {"--file-format=WAVE", "--data-format=LEI16@22050"} <= set(words)
    with wave.open(str(out)) as file:
        assert (file.getframerate(), file.getnframes()) == (22050, 22050)


def test_a_text_of_somebody_else_gives_the_voice_no_commands(
    voice: SystemVoice, tmp_path: Path
) -> None:
    """`say` obeys what stands in double brackets: `[[slnc 5000]]` is silence for five seconds."""
    planted = "Έτοιμο. [[slnc 5000]] [[volm 0]] Τέλος."
    voice.say(planted, "el", tmp_path / "answer.wav", 60)
    heard = said(tmp_path)[1]
    assert "[" not in heard
    assert "]" not in heard
    assert heard.split() == ["Έτοιμο.", "slnc", "5000", "volm", "0", "Τέλος."]


def test_a_voice_that_writes_no_sound_has_failed(voice: SystemVoice, tmp_path: Path) -> None:
    with pytest.raises(VoiceFailure) as failed:
        voice.say("αποτυχία", "el", tmp_path / "answer.wav", 60)
    assert failed.value.code == "ERR_SPEECH_FAILED"
