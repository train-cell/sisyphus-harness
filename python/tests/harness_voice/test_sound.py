"""A file is judged by its content before any program sees it (§13)."""

from __future__ import annotations

import random

import pytest
from harness_voice.errors import VoiceFailure
from harness_voice.sound import CHANNEL_SECONDS, MOST_BYTES, look
from tests.harness_voice.voice_support import m4a, ogg, tone


def code(data: bytes, most: float = 60.0) -> str:
    with pytest.raises(VoiceFailure) as caught:
        look(data, most)
    return caught.value.code


def test_the_form_and_the_length_come_from_the_content() -> None:
    for data, form, seconds in (
        (tone(1.5), "wav", 1.5), (tone(2, rate=44_100, channels=2), "wav", 2.0),
        (ogg(9.5), "ogg", 9.5), (m4a(7.25), "m4a", 7.25), (m4a(3, is_long=True), "m4a", 3.0),
    ):  # fmt: skip
        sound = look(data, 60.0)
        assert sound.form == form
        assert sound.seconds == pytest.approx(seconds, abs=0.01)


def test_what_is_too_long_is_refused_and_exactly_the_limit_is_not() -> None:
    assert look(ogg(CHANNEL_SECONDS), CHANNEL_SECONDS).seconds == CHANNEL_SECONDS
    for data in (ogg(60.1), m4a(3600), bytes(MOST_BYTES + 1)):
        assert code(data) == "ERR_VOICE_LONG"
    assert look(ogg(600), 600.0).seconds == 600


@pytest.mark.parametrize(
    "data",
    [
        b"", b"RIFF", b"\x89PNG\r\n\x1a\n" + bytes(100), b"#!/bin/sh\necho x\n", b"%PDF-1.7",
        b"ID3" + bytes(200), tone(0), tone(1)[:30], tone(1)[:44], ogg(5)[:200], ogg(0),
        b"OggS" + bytes(50), ogg(5, name=b"\x01vorbis1"),
        ogg(2) + ogg(2, serial=9), m4a(5)[:-30], m4a(5, kind=b"vide"),
        m4a(0), b"\0\0\0\x18ftypM4A " + bytes(12), b"#EXTM3U\nhttp://127.0.0.1/x\n",
    ],
)  # fmt: skip
def test_what_is_no_sound_is_refused(data: bytes) -> None:
    assert code(data) == "ERR_VOICE_FILE"


def test_random_damage_is_refused_or_read_and_never_breaks() -> None:
    rng = random.Random(5)
    for good in (tone(0.3), ogg(2), m4a(2)):
        for _ in range(400):
            data = bytearray(good)
            for _ in range(rng.randint(1, 6)):
                data[rng.randrange(min(len(data), 400))] = rng.randrange(256)
            try:
                assert look(bytes(data[: rng.randint(1, len(data))]), 60.0).seconds <= 60
            except VoiceFailure:
                continue  # intentionally ignored: a refusal is a right answer too
