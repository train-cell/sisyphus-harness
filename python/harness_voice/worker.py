"""The voice as a program: `python -m harness_voice --app-home <folder>`.

One JSON request on each line of the input, one answer on each line of the output. A sound comes as
the name of a file or as its bytes in base64, and goes back as bytes: no file with a voice in it
stays behind.

    {"id": "1", "op": "hear", "data": "T2dnUw…", "from_channel": true}
    {"id": "1", "ok": {"text": "Φτιάξε το bug", "language": "el", "seconds": 3.2, "by": "…"}}
"""

from __future__ import annotations

import argparse
import base64
import binascii
import inspect
import json
import os
import signal
import stat
import sys
from collections.abc import Callable, Iterable, Iterator
from functools import partial
from pathlib import Path
from types import FrameType
from typing import Any, Final, NoReturn, TextIO

from harness_voice import wall
from harness_voice.convert import ffmpeg, to_ogg, to_wav
from harness_voice.errors import VoiceFailure
from harness_voice.folder import SoundFolder
from harness_voice.hearing import Transcriber, words_of
from harness_voice.language import language_of
from harness_voice.models import digest_of
from harness_voice.settings import read_settings
from harness_voice.sound import CHANNEL_SECONDS, LOCAL_SECONDS, MOST_BYTES, look
from harness_voice.speakable import speakable
from harness_voice.speech import Voice

type Json = dict[str, Any]
LINE: Final = MOST_BYTES * 4 // 3 + 4096
# A slow machine needs several times the length of a message to understand it.
HEAR_SECONDS: Final = 300.0
SAY_SECONDS: Final = 60.0


class VoiceWorker:
    def __init__(self, app_home: Path) -> None:
        self._app_home = app_home
        self._folder = SoundFolder(app_home)
        self._folder.sweep()
        self._hearing: list[Transcriber] = []
        self._speech: list[Voice] = []
        self._is_set = False
        self._operations: dict[str, Callable[..., Json]] = {
            "status": self.status, "hear": self.hear, "say": self.say,
        }  # fmt: skip

    def _set_up(self) -> None:
        """Reads the settings of the owner once. A file that is not right is the answer to each
        request, and it is read again for the next one: whoever asks hears why, and can mend it."""
        if not self._is_set:
            self._hearing, self._speech = read_settings(self._app_home)
            self._is_set = True

    def close(self) -> None:
        """Removes what is still there."""
        self._folder.sweep()

    def answer(self, line: str) -> Json:
        request_id: str | None = None
        named = ""
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or not isinstance(request.get("id"), str):
                raise VoiceFailure("ERR_VOICE_REQUEST", "a request is an object with an id")
            request_id = request.pop("id")
            named = str(request.pop("op", ""))
            operation = self._operations.get(named)
            if operation is None:
                raise VoiceFailure(
                    "ERR_VOICE_REQUEST", f"op is one of {', '.join(self._operations)}"
                )
            self._check(operation, request)
            self._set_up()
            return {"id": request_id, "ok": operation(**request)}
        except VoiceFailure as failure:
            return self._refusal(request_id, failure)
        except (ValueError, RecursionError):
            return self._refusal(request_id, VoiceFailure("ERR_VOICE_REQUEST", "this is no JSON"))
        except OSError as problem:
            # The name of a file could say something about the person, so only the kind goes out.
            detail = f"{type(problem).__name__} {problem.errno}"
            code = "ERR_SPEECH_FAILED" if named == "say" else "ERR_VOICE_FAILED"
            return self._refusal(request_id, VoiceFailure(code, detail))

    @staticmethod
    def _refusal(request_id: str | None, failure: VoiceFailure) -> Json:
        texts = {"text_el": failure.text_el, "text_en": failure.text_en}
        return {
            "id": request_id,
            "error": {"code": failure.code, "detail": failure.detail, **texts},
        }

    @staticmethod
    def _check(operation: Callable[..., Json], given: Json) -> None:
        kinds = {"str": str, "bool": bool}
        members = inspect.signature(operation).parameters
        for name, value in given.items():
            if name not in members or type(value) is not kinds[members[name].annotation]:
                raise VoiceFailure("ERR_VOICE_REQUEST", f"the member {name[:40]!r} is not right")
        for name, member in members.items():
            if member.default is member.empty and name not in given:
                raise VoiceFailure("ERR_VOICE_REQUEST", f"the member {name!r} is missing")

    def status(self) -> Json:
        """What is there and what is missing. This starts no program."""
        return {
            "hearing": [
                {"name": one.name, "missing": _said(one.missing), **_known(one)}
                for one in self._hearing
            ],
            "speech": [
                {
                    "name": one.name,
                    "el": _said(partial(one.missing, "el")),
                    "en": _said(partial(one.missing, "en")),
                    **_known(one),
                }
                for one in self._speech
            ],
            "ffmpeg": ffmpeg() is not None,
            "wall": wall.name(),
        }

    def hear(self, path: str = "", data: str = "", from_channel: bool = False) -> Json:
        """The words of a sound. The sound is gone when the answer is there, also after an error."""
        most = CHANNEL_SECONDS if from_channel else LOCAL_SECONDS
        content = _content(path, data)
        sound = look(content, most)
        with self._folder.work() as folder:
            ear, before = _first(self._hearing, lambda one: one.missing())
            if ear is None:
                raise VoiceFailure("ERR_VOICE_NONE", "no program and no model are there")
            wav, seconds = to_wav(content, sound, folder, most)
            text = words_of(ear.hear(wav, folder, HEAR_SECONDS))
        return {
            "text": text,
            "language": language_of(text),
            "seconds": round(seconds, 2),
            "by": ear.name,
            "passed_over": before,
        }

    def say(self, text: str, as_ogg: bool = True) -> Json:
        """A sound with the part of an answer that can be said."""
        words, language = speakable(text)
        if not words:
            raise VoiceFailure("ERR_SPEECH_NONE", "there is nothing to say")
        voice, before = _first(self._speech, lambda one: one.missing(language))
        if voice is None:
            raise VoiceFailure("ERR_SPEECH_NONE", f"no voice for {language}")
        with self._folder.work() as folder:
            wav, ogg = folder / "said.wav", folder / "said.ogg"
            voice.say(words, language, wav, SAY_SECONDS)
            is_ogg = as_ogg and to_ogg(wav, ogg)
            data = (ogg if is_ogg else wav).read_bytes()
        return {
            "data": base64.b64encode(data).decode("ascii"),
            "form": "ogg" if is_ogg else "wav",
            "words": words,
            "language": language,
            "by": voice.name,
            "passed_over": before,
        }


def _first[T: (Transcriber, Voice)](
    engines: list[T], missing: Callable[[T], str]
) -> tuple[T | None, list[str]]:
    """The first one that is there, and the names of the ones before it. The owner wanted those
    first, so the answer says that they were passed over."""
    before: list[str] = []
    for one in engines:
        if not missing(one):
            return one, before
        before.append(one.name)
    return None, before


def _said(missing: Callable[[], str]) -> str:
    try:
        return missing()
    except VoiceFailure as failure:
        return failure.detail


def _known(engine: Transcriber | Voice) -> Json:
    """What the owner has said about its models: the license, and whether the content is checked."""
    models = engine.models()
    return {
        "license": ", ".join(dict.fromkeys(one.license for one in models if one.license)),
        "is_checked": bool(models) and all(one.sha256 for one in models),
    }


def _content(path: str, data: str) -> bytes:
    if bool(path) == bool(data):
        raise VoiceFailure("ERR_VOICE_REQUEST", "a sound is either a path or data")
    if data:
        try:
            return base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise VoiceFailure("ERR_VOICE_REQUEST", "data is not base64") from None
    try:
        handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except (OSError, ValueError):
        raise VoiceFailure("ERR_VOICE_FILE", "the file cannot be opened") from None
    try:
        if not stat.S_ISREG(os.fstat(handle).st_mode):
            raise VoiceFailure("ERR_VOICE_FILE", "this is no ordinary file")
        with os.fdopen(handle, "rb", closefd=False) as file:
            return file.read(MOST_BYTES + 1)
    finally:
        os.close(handle)


def _lines(source: TextIO) -> Iterator[str]:
    """Each line, and of one that is too long only the beginning. That is no JSON then, and it gets
    one answer and not many."""
    while line := source.readline(LINE + 1):
        rest = line
        while len(rest) > LINE and not rest.endswith("\n"):
            rest = source.readline(LINE + 1)
        yield line


def serve(worker: VoiceWorker, lines: Iterable[str]) -> None:
    for line in lines:
        if line.strip():
            print(json.dumps(worker.answer(line), ensure_ascii=False), flush=True)


def main(arguments: list[str] | None = None) -> int:
    options = argparse.ArgumentParser(
        prog="harness_voice", description="Speech with local programs."
    )
    what = options.add_mutually_exclusive_group(required=True)
    what.add_argument("--app-home", type=Path, help="work, one JSON request on each line")
    what.add_argument("--digest", type=Path, help="say the sha256 of a model, for the settings")
    given = options.parse_args(arguments)
    if given.digest is not None:
        if not given.digest.exists():
            print("harness_voice: the model is not there", file=sys.stderr)
            return 1
        print(digest_of(given.digest))
        return 0

    def stop(number: int, frame: FrameType | None) -> NoReturn:
        # So the blocks that remove a sound run before the program ends.
        raise SystemExit(128 + number)

    ends = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
    earlier = [signal.signal(number, stop) for number in ends]
    try:
        return _work(given.app_home, ends)
    finally:
        for number, one in zip(ends, earlier, strict=True):
            signal.signal(number, one)


def _work(app_home: Path, ends: tuple[signal.Signals, ...]) -> int:
    try:
        worker = VoiceWorker(app_home)
    except VoiceFailure as failure:
        print(f"harness_voice: {failure.code}: {failure.detail}", file=sys.stderr)
        return 1
    except OSError as problem:
        print(f"harness_voice: {type(problem).__name__}", file=sys.stderr)
        return 1
    try:
        serve(worker, _lines(sys.stdin))
    finally:
        # The signal can come while a sound is just being removed.
        for number in ends:
            signal.signal(number, signal.SIG_IGN)
        worker.close()
    return 0
