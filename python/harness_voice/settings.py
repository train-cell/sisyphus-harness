"""`$APP_HOME/config/voice.json`: which programs and models the owner has. Without it nothing
listens, and only the voices of the system can speak.

    {"hearing": [{"kind": "whisper.cpp", "model": {"path": "/models/ggml-small.bin",
                                                   "license": "MIT", "sha256": "1be3a9…"}}],
     "speech": [{"kind": "piper", "voices": {"el": "/voices/el.onnx"}}, {"kind": "system"}]}

The first one that is there is used, and the answer names the ones before it. A model is its path,
or its path with what the owner knows about it. With a digest it is checked before it is used.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Final

from harness_voice.errors import VoiceFailure
from harness_voice.hearing import LocalServer, MlxWhisper, Transcriber, WhisperCpp
from harness_voice.models import Model
from harness_voice.speech import Kokoro, Piper, SystemVoice, Voice

_HEARING: Final[dict[str, tuple[Any, frozenset[str]]]] = {
    "whisper.cpp": (WhisperCpp, frozenset({"model"})),
    "mlx-whisper": (MlxWhisper, frozenset({"model"})),
    "server": (LocalServer, frozenset({"url", "model"})),
}
_SPEECH: Final[dict[str, tuple[Any, frozenset[str]]]] = {
    "system": (SystemVoice, frozenset({"voices"})),
    "piper": (Piper, frozenset({"voices"})),
    "kokoro": (Kokoro, frozenset({"model", "voices_file", "voice"})),
}


def read_settings(app_home: Path) -> tuple[list[Transcriber], list[Voice]]:
    place = app_home / "config" / "voice.json"
    if not place.exists():
        return [], [SystemVoice()]
    try:
        value = json.loads(place.read_text(encoding="utf-8"))
        hearing = [_made(_HEARING, one) for one in value.get("hearing", [])]
        speech = [_made(_SPEECH, one) for one in value.get("speech", [{"kind": "system"}])]
    except (OSError, ValueError, TypeError, AttributeError, KeyError) as problem:
        raise VoiceFailure(
            "ERR_VOICE_SETTINGS", f"config/voice.json is not right ({type(problem).__name__})"
        ) from None
    return hearing, speech


def _made(kinds: dict[str, tuple[Any, frozenset[str]]], one: dict[str, Any]) -> Any:
    kind, allowed = kinds[one["kind"]]
    given = {name: value for name, value in one.items() if name != "kind"}
    if set(given) - allowed:
        raise ValueError("a member that is not known")
    return kind(**{name: _member(one["kind"], name, value) for name, value in given.items()})


def _member(kind: str, name: str, value: Any) -> Any:
    if name == "voices":
        if not isinstance(value, dict) or not set(value) <= {"el", "en"}:
            raise ValueError("voices has another form")
        return {
            language: _text(name, voice) if kind == "system" else _model(voice)
            for language, voice in value.items()
        }
    if name in ("model", "voices_file") and kind != "server":
        return _model(value)
    return _text(name, value)


def _model(value: Any) -> Model:
    if isinstance(value, str):
        return Model(value)
    if not isinstance(value, dict) or not {"path"} <= set(value) <= {"path", "sha256", "license"}:
        raise ValueError("a model has a path, and also a sha256 and a license")
    model = Model(**{name: _text(name, text) for name, text in value.items()})
    if "sha256" in value and re.fullmatch(r"[0-9a-fA-F]{64}", model.sha256) is None:
        raise ValueError("a sha256 has 64 signs")
    return model


def _text(name: str, value: Any) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{name} has another type")
    return value
