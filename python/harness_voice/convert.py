"""One form for the programs that listen, and one for the messenger. `ffmpeg` does both when it is
there. An ordinary WAV needs no program.

A file from somebody else goes to ffmpeg with one reader, a few decoders and no protocol but `file`,
and with limits of time, memory and length."""

from __future__ import annotations

import array
import shutil
import sys
import wave
from pathlib import Path
from typing import Final

from harness_voice import programs
from harness_voice.errors import VoiceFailure
from harness_voice.sound import SHORTEST_SECONDS, Form, Plain, Sound

RATE: Final = 16_000
MEMORY: Final = 512 * 1024 * 1024
# The reader of each form, and what may be in it.
_READS: Final[dict[Form, tuple[str, str]]] = {
    "wav": ("wav", "pcm_u8,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_f64le"),
    "ogg": ("ogg", "opus,libopus"),
    "m4a": ("mov", "aac,aac_at,alac,alac_at"),
    "mp3": ("mp3", "mp3,mp3float,mp3_at"),
}
# Some recorders put a short silence around the sound that they do not count.
_SPARE: Final = 0.5
_COMMON: Final = (
    *("-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", str(64 << 20)),
    *("-protocol_whitelist", "file"),
)


def ffmpeg() -> str | None:
    return shutil.which("ffmpeg", path=programs.SEARCH)


def to_wav(content: bytes, sound: Sound, folder: Path, most: float) -> tuple[Path, float]:
    """A file with one channel and 16,000 samples a second, and its length. The length that a file
    says can be a lie, so the sound itself is measured here too."""
    out = folder / "voice.wav"
    if sound.plain is not None:
        _by_ourselves(content, sound.plain, out)
    else:
        source = folder / f"sound.{sound.form}"
        source.write_bytes(content)
        _with_ffmpeg(source, sound.form, out, most)
    with wave.open(str(out), "rb") as file:
        seconds = file.getnframes() / RATE
    if seconds > most + _SPARE:
        raise VoiceFailure("ERR_VOICE_LONG", f"more than the {most:.0f} s that it may have")
    if seconds < SHORTEST_SECONDS:
        raise VoiceFailure("ERR_VOICE_FILE", "there is no sound in it")
    return out, seconds


def _with_ffmpeg(source: Path, form: Form, out: Path, most: float) -> None:
    program = ffmpeg()
    if program is None:
        raise VoiceFailure("ERR_VOICE_NONE", f"ffmpeg is needed for {form}")
    reader, decoders = _READS[form]
    command = [
        program, *_COMMON, "-codec_whitelist", decoders, "-threads", "1", "-f", reader,
        "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(RATE),
        "-c:a", "pcm_s16le", "-t", str(int(most) + 2), "-f", "wav", "-bitexact", str(out),
    ]  # fmt: skip
    done = programs.run(command, out.parent, 60.0, memory=MEMORY)
    if done.stopped or done.code != 0 or not out.is_file():
        raise VoiceFailure("ERR_VOICE_FILE", f"ffmpeg: {done.stopped or f'exit code {done.code}'}")


def to_ogg(source: Path, out: Path) -> bool:
    """Ogg with Opus, as messengers want it. False when no program is there that can do it."""
    program = ffmpeg()
    if program is None:
        return False
    command = [
        program, *_COMMON, "-f", "wav", "-i", str(source), "-ac", "1", "-ar", "48000",
        "-c:a", "libopus", "-b:a", "32k", "-map_metadata", "-1", "-f", "ogg", str(out),
    ]  # fmt: skip
    done = programs.run(command, out.parent, 60.0, memory=MEMORY)
    return not done.stopped and done.code == 0 and out.is_file()


def _by_ourselves(content: bytes, plain: Plain, out: Path) -> None:
    """Samples of 16 bits, brought to one channel and the wanted rate."""
    samples = array.array("h", content[plain.begin : plain.end])
    if sys.byteorder == "big":
        samples.byteswap()
    channels, rate = plain.channels, plain.rate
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
