"""One form for the programs that listen, and one for the messenger. `ffmpeg` does both when it is
there. An ordinary WAV needs no program."""

from __future__ import annotations

import array
import shutil
import sys
import wave
from pathlib import Path
from typing import Final

from harness_voice import programs
from harness_voice.errors import VoiceFailure
from harness_voice.sound import Form

RATE: Final = 16_000
_DEMUXER: Final[dict[Form, str]] = {"wav": "wav", "ogg": "ogg", "m4a": "mov"}


def ffmpeg() -> str | None:
    return shutil.which("ffmpeg", path=programs.SEARCH)


def to_wav(source: Path, form: Form, out: Path, seconds: float) -> None:
    """One channel with 16,000 samples a second."""
    if form == "wav" and _by_ourselves(source, out):
        return
    program = ffmpeg()
    if program is None:
        raise VoiceFailure("ERR_VOICE_NONE", f"ffmpeg is needed for {form}")
    # The form was found from the content, and nothing but a file is opened: a list or an address
    # inside of a hostile file leads nowhere.
    command = [
        program, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file",
        "-f", _DEMUXER[form], "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
        "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", "-t", str(int(seconds) + 1), "-f", "wav",
        str(out),
    ]  # fmt: skip
    done = programs.run(command, out.parent, 60.0)
    if done.stopped or done.code != 0 or not out.is_file():
        raise VoiceFailure("ERR_VOICE_FILE", f"ffmpeg: {done.stopped or f'exit code {done.code}'}")


def to_ogg(source: Path, out: Path) -> bool:
    """Ogg with Opus, as messengers want it. False when no program is there that can do it."""
    program = ffmpeg()
    if program is None:
        return False
    command = [
        program, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file",
        "-f", "wav", "-i", str(source), "-ac", "1", "-ar", "48000", "-c:a", "libopus",
        "-b:a", "32k", "-map_metadata", "-1", "-f", "ogg", str(out),
    ]  # fmt: skip
    done = programs.run(command, out.parent, 60.0)
    return not done.stopped and done.code == 0 and out.is_file()


def _by_ourselves(source: Path, out: Path) -> bool:
    """Samples of 16 bits, brought to one channel and the wanted rate. False for any other kind."""
    try:
        with wave.open(str(source), "rb") as file:
            channels, width, rate = file.getnchannels(), file.getsampwidth(), file.getframerate()
            if width != 2:
                return False
            samples = array.array("h", file.readframes(file.getnframes()))
    except (wave.Error, EOFError, ValueError):
        return False
    if sys.byteorder == "big":
        samples.byteswap()
    count = len(samples) // channels
    single = [sum(samples[at * channels : (at + 1) * channels]) // channels for at in range(count)]
    # Between two samples lies a straight line. That is good enough for speech.
    made = array.array("h")
    for at in range(count * RATE // rate):
        place = at * rate / RATE
        first = int(place)
        after = single[min(first + 1, count - 1)]
        made.append(round(single[first] + (after - single[first]) * (place - first)))
    if sys.byteorder == "big":
        made.byteswap()
    with wave.open(str(out), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes(made.tobytes())
    return True
