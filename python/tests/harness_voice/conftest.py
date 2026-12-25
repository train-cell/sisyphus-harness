"""A voice worker whose programs are stand-ins."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tests.harness_voice.voice_support import STAND_IN, Desk


@pytest.fixture
def desk(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Desk:
    for name in ("hearing.WhisperCpp", "hearing.MlxWhisper", "speech.Piper"):
        kind, cls = name.split(".")
        module = __import__(f"harness_voice.{kind}", fromlist=[cls])
        original = getattr(module, cls).__init__

        def made(self: Any, *args: Any, _original: Any = original, **more: Any) -> None:
            _original(self, *args, **{"program": STAND_IN, **more})

        # stands in: programs that listen and speak, which are not ours and need large models. The
        # stand-in is a real program behind the real wall.
        monkeypatch.setattr(getattr(module, cls), "__init__", made)
    return Desk(tmp_path)
