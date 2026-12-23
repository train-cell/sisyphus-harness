"""`$APP_HOME/config/voice.json`: which programs and models the owner has. Without it nothing
listens, and only the voices of the system can speak.

    {"hearing": [{"kind": "whisper.cpp", "model": "/models/ggml-small.bin"}],
     "speech": [{"kind": "piper", "voices": {"el": "/voices/el.onnx"}}, {"kind": "system"}]}

The first one that is there is used.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Final

from harness_voice.errors import VoiceFailure
from harness_voice.hearing import LocalServer, MlxWhisper, Transcriber, WhisperCpp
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
            "ERR_VOICE_REQUEST", f"config/voice.json is not right ({type(problem).__name__})"
        ) from None
    return hearing, speech


def _made(kinds: dict[str, tuple[Any, frozenset[str]]], one: dict[str, Any]) -> Any:
    kind, allowed = kinds[one["kind"]]
    given = {name: value for name, value in one.items() if name != "kind"}
    if set(given) - allowed:
        raise ValueError("a member that is not known")
    for name, value in given.items():
        is_right = (
            isinstance(value, dict)
            and set(value) <= {"el", "en"}
            and all(isinstance(voice, str) for voice in value.values())
            if name == "voices"
            else isinstance(value, str)
        )
        if not is_right:
            raise ValueError(f"{name} has another type")
    return kind(**given)
