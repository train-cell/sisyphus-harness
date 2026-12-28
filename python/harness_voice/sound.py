"""What is in a sound file. It is looked at here before any program sees it: a file from somebody
else can be anything, and its name says nothing.

Four forms are known: WAV, Ogg with Opus (what messengers send), MP4 with sound (`.m4a`) and MP3.
Only the frame around the sound is read, to know the form and the length.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from typing import Final, Literal

from harness_voice.errors import VoiceFailure

type Form = Literal["wav", "ogg", "m4a", "mp3"]
MOST_BYTES: Final = 25 * 1024 * 1024
# What a phone or a channel may send, and what somebody at the computer may.
CHANNEL_SECONDS: Final = 60.0
LOCAL_SECONDS: Final = 600.0
SHORTEST_SECONDS: Final = 0.1
OPUS_RATE: Final = 48_000


@dataclass(frozen=True, slots=True)
class Sound:
    form: Form
    # What the file says. Whoever has read the sound knows better.
    seconds: float
    # For a WAV with samples of 16 bits, which needs no program.
    plain: Plain | None = None


@dataclass(frozen=True, slots=True)
class Plain:
    """Where the samples lie in the file, and how many channels and samples a second there are."""

    begin: int
    end: int
    channels: int
    rate: int


def _broken(why: str) -> VoiceFailure:
    return VoiceFailure("ERR_VOICE_FILE", why)


def look(data: bytes, most_seconds: float) -> Sound:
    """The form and the length of a sound, or a refusal."""
    if len(data) > MOST_BYTES:
        raise VoiceFailure("ERR_VOICE_LONG", f"{len(data)} bytes")
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        sound = _wav(data)
    elif data[:4] == b"OggS":
        sound = Sound("ogg", _ogg_seconds(data))
    elif data[4:8] == b"ftyp":
        sound = Sound("m4a", _mp4_seconds(data))
    elif data[:3] == b"ID3" or _mp3_frame(data, 0) is not None:
        sound = Sound("mp3", _mp3_seconds(data))
    else:
        raise _broken("the content is none of wav, ogg, m4a and mp3")
    if not sound.seconds >= SHORTEST_SECONDS:
        raise _broken("there is no sound in it")
    if sound.seconds > most_seconds:
        raise VoiceFailure("ERR_VOICE_LONG", f"{sound.seconds:.0f} s of {most_seconds:.0f} s")
    return sound


def _wav(data: bytes) -> Sound:
    at, rate = 12, 0
    kind = (0, 0, 0, 0)
    while at + 8 <= len(data):
        name, size = data[at : at + 4], struct.unpack_from("<I", data, at + 4)[0]
        if name == b"fmt " and size >= 16 and at + 24 <= len(data):
            form, channels, found, speed, _, bits = struct.unpack_from("<HHIIHH", data, at + 8)
            if form == 0xFFFE and size >= 40 and at + 48 <= len(data):
                # The longer description has the real kind further behind.
                form = struct.unpack_from("<H", data, at + 32)[0]
            if form not in (1, 3) or not 1 <= channels <= 8:
                raise _broken("a wav of a kind that is not known here")
            if not 8_000 <= found <= 192_000 or speed != found * channels * bits // 8:
                raise _broken("a wav with a wrong speed")
            rate = int(speed)
            if bits % 8 or not bits:
                raise _broken("a wav with a wrong size of its samples")
            kind = (form, bits, channels, found)
        elif name == b"data":
            if not rate:
                raise _broken("a wav without its description")
            # A recorder that was cut off leaves a size of zero or of everything.
            held = min(size or len(data), len(data) - at - 8)
            form, bits, channels, found = kind
            plain = None
            if (form, bits) == (1, 16):
                whole = held - held % (2 * channels)
                plain = Plain(at + 8, at + 8 + whole, channels, found)
            return Sound("wav", held / rate, plain)
        at += 8 + size + size % 2
    raise _broken("a wav without sound")


def _ogg_seconds(data: bytes) -> float:
    """Each page says how many samples there are up to its end. Every page is walked, so a page that
    is cut or put together wrong is seen."""
    at, last, skip, stream = 0, 0, 0, None
    while at < len(data):
        head = data[at : at + 27]
        if len(head) < 27 or head[:4] != b"OggS" or head[4] != 0:
            raise _broken("an ogg with a broken page")
        position, serial = struct.unpack_from("<qI", head, 6)
        parts = data[at + 27 : at + 27 + head[26]]
        size = 27 + len(parts) + sum(parts)
        if len(parts) < head[26] or at + size > len(data):
            raise _broken("an ogg that was cut off")
        if stream is None:
            body = data[at + 27 + len(parts) : at + size]
            if body[:8] != b"OpusHead" or len(body) < 19:
                raise _broken("an ogg with something else than opus")
            stream, skip = serial, struct.unpack_from("<H", body, 10)[0]
        elif serial != stream:
            raise _broken("an ogg with more than one stream")
        if position > last:
            last = position
        at += size
    return max(0, last - skip) / OPUS_RATE


def _mp4_seconds(data: bytes) -> float:
    movie = _box(data, b"moov", 0, len(data))
    if movie is None:
        raise _broken("an m4a without its description")
    header = _box(data, b"mvhd", *movie)
    if header is None or header[1] - header[0] < 32:
        raise _broken("an m4a without its length")
    if b"soun" not in data[movie[0] : movie[1]]:
        raise _broken("an m4a without sound")
    if b"vide" in data[movie[0] : movie[1]]:
        raise _broken("a film and no sound file")
    at = header[0]
    # The first version has times of four bytes, the second one of eight.
    is_long = data[at] == 1
    scale, length = struct.unpack_from(
        ">IQ" if is_long else ">II", data, at + (20 if is_long else 12)
    )
    if not scale:
        raise _broken("an m4a with a wrong length")
    return float(length) / float(scale)


# Of the third layer, in thousands of bits a second: the first version, and the two after it.
_BITS_1: Final = (32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
_BITS_2: Final = (8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)
_RATES: Final = {
    3: (44_100, 48_000, 32_000),
    2: (22_050, 24_000, 16_000),
    0: (11_025, 12_000, 8_000),
}
# Fewer frames than these are found by chance in any file.
_LEAST_FRAMES: Final = 3


def _mp3_frame(data: bytes, at: int) -> tuple[int, float] | None:
    """The bytes and the seconds of the frame that begins here."""
    if at + 4 > len(data) or data[at] != 0xFF or data[at + 1] & 0xE6 != 0xE2:
        return None
    version, bits, rate = data[at + 1] >> 3 & 3, data[at + 2] >> 4, data[at + 2] >> 2 & 3
    if version not in _RATES or bits in (0, 15) or rate == 3:
        return None
    speed = (_BITS_1 if version == 3 else _BITS_2)[bits - 1] * 1000
    samples, per_second = 1152 if version == 3 else 576, _RATES[version][rate]
    return samples // 8 * speed // per_second + (data[at + 2] >> 1 & 1), samples / per_second


def _mp3_seconds(data: bytes) -> float:
    """Every frame is walked from the first one on. What stands before and after them is the text of
    the file: its title, for example."""
    at, count, seconds = 0, 0, 0.0
    if data[:3] == b"ID3":
        if len(data) < 10 or any(byte > 127 for byte in data[6:10]):
            raise _broken("an mp3 with a broken beginning")
        size = data[6] << 21 | data[7] << 14 | data[8] << 7 | data[9]
        at = 10 + size + (10 if data[5] & 16 else 0)
    # Some programs leave a little nothing between the text and the sound.
    at = len(data) - len(data[at:].lstrip(b"\0"))
    while (frame := _mp3_frame(data, at)) is not None and at + frame[0] <= len(data):
        at, count, seconds = at + frame[0], count + 1, seconds + frame[1]
    if count < _LEAST_FRAMES:
        raise _broken("an mp3 without sound")
    return seconds


def _box(data: bytes, wanted: bytes, at: int, end: int) -> tuple[int, int] | None:
    """Where the content of a box begins and ends."""
    while at + 8 <= end:
        size, name = struct.unpack_from(">I4s", data, at)
        head = 8
        if size == 1 and at + 16 <= end:
            size, head = struct.unpack_from(">Q", data, at + 8)[0], 16
        size = size or end - at
        if size < head or at + size > end:
            raise _broken("an m4a that was cut off")
        if name == wanted:
            return at + head, at + size
        at += size
    return None
