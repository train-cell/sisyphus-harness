"""One line of text in every other form in which a person could still read it.

A name can stand in a file as `%CE%93`, as base64, with a sign between its letters that nobody
sees, or with a Cyrillic letter that looks like a Latin one. Nobody has to have hidden it: a tool
that writes an address or a notebook does this by itself.
"""

from __future__ import annotations

import base64
import binascii
import html
import re
import unicodedata
import urllib.parse
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from functools import partial
from typing import Final

from harness_dev.owner_words import skeleton

PERCENT, HTML, ESCAPES, MAIL = "percent", "html", "escapes", "mail"
BASE64, HEX, UNSEEN, ALIKE = "base64", "hex", "unseen", "look-alike"
SOUND, TWO_LINES = "other-spelling", "two-lines"

_DEEPEST: Final = 4
_MOST_FORMS: Final = 200
_SHORTEST_PIECE: Final = 8

_ESCAPE: Final = re.compile(
    r"(?P<bytes>(?:\\x[0-9a-fA-F]{2})+)|(?P<octal>(?:\\[0-3][0-7]{2})+)"
    r"|(?P<units>(?:\\u[0-9a-fA-F]{4})+)|\\u\{(?P<braced>[0-9a-fA-F]{1,6})\}"
    r"|\\U(?P<long>[0-9a-fA-F]{8})|\\(?P<one>[nrt/\"'])"
)
_ONE: Final = {"n": "\n", "r": "\n", "t": "\t"}
_MAIL: Final = re.compile(r"(?:=[0-9A-F]{2})+")
_BASE64: Final = re.compile(r"[A-Za-z0-9+/_-]{8,}={0,2}")
_HEX: Final = re.compile(r"(?<![0-9a-zA-Z])(?:[0-9a-f]{2}){5,}(?![0-9a-zA-Z])", re.IGNORECASE)
_BLOCK: Final = re.compile(r"[\s\"'#*>/|,+]*([A-Za-z0-9+/_-]{16,}={0,2})[\s\"',\\+]*")
# What stands at the end of a line, and at the beginning of the next one, when a text goes on.
_LINE_END: Final = re.compile(r"[\s\"'\\+\-\u00ad\u2010]*$")
_LINE_START: Final = re.compile(r"^[\s\"'#*>/|+]*")

# Letters that look like a Latin one, by their small or large form.
_LOOKS_LATIN: Final = str.maketrans(
    {
        **dict(zip("аеорсухіјѕһԁԛԝӏ", "aeopcyxijshdqwl", strict=True)),
        **dict(zip("АВЕКМНОРСТУХІЈЅԌПГ", "ABEKMHOPCTYXIJSGPG", strict=True)),
        **dict(zip("αεικνορτυχωςγη", "aeikvoptuxwsyn", strict=True)),
        **dict(zip("ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", "ABEZHIKMNOPTYX", strict=True)),
        **dict(zip("ıɑɡⅼ|", "iagll", strict=True)),
    }
)
_LOOKS_GREEK: Final = str.maketrans(
    {
        **dict(zip("aeikvoptuxwsyn", "αεικνορτυχωςγη", strict=True)),
        **dict(zip("ABEZHIKMNOPTYX", "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", strict=True)),
        **dict(zip("аеорсухі", "αεορςυχι", strict=True)),
        **dict(zip("АВЕКМНОРТУХІ", "ΑΒΕΚΜΗΟΡΤΥΧΙ", strict=True)),
    }
)
_DIGITS: Final = str.maketrans("013457", "oieast")
_DIGITS_WITH_L: Final = str.maketrans("013457", "oleast")
_WORD: Final = re.compile(r"[^\W_]{3,}")

# Spellings of one sound, in the letters that `skeleton` leaves.
_SOUNDS: Final = tuple(
    (re.compile(old), new)
    for old, new in (
        ("ph", "f"),
        ("ks", "x"),
        ("[ck]h", "h"),
        ("o[uy]", "u"),
        ("ai", "e"),
        ("[eouyg]i", "i"),
        ("gh", "g"),
        ("[jy]", "i"),
        ("w", "o"),
        ("mp", "b"),
        ("n[td]", "d"),
        ("[gn][gkq]", "g"),
        ("v", "b"),
        ("[cq]", "k"),
        (r"(\w)\1+", r"\1"),
    )
)


@dataclass(frozen=True, slots=True)
class Form:
    text: str
    # How it was found, the last step at the end. Empty: as it stands there.
    how: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Lines:
    """What stands on one line, or goes on over more of them. The numbers begin at 1."""

    first: int
    last: int
    text: str
    # Two lines as if they were one, by a guess.
    is_guess: bool = False


def lines_of(text: str) -> Iterator[Lines]:
    """Every line, every two that follow each other, and every block of base64."""
    lines = text.splitlines()
    for number, line in enumerate(lines, start=1):
        yield Lines(number, number, line)
        if number < len(lines) and line.strip() and lines[number].strip():
            before = _LINE_END.sub("", line)[-_NEAR:]
            after = _LINE_START.sub("", lines[number])[:_NEAR]
            yield Lines(number, number + 1, before + after, True)
            yield Lines(number, number + 1, f"{before} {after}", True)
    yield from _blocks(lines)


_NEAR: Final = 200


def _blocks(lines: list[str]) -> Iterator[Lines]:
    first, pieces = 0, list[str]()
    for number, line in enumerate([*lines, ""], start=1):
        if found := _BLOCK.fullmatch(line):
            first = first if pieces else number
            pieces.append(found[1])
            continue
        if len(pieces) > 1:
            yield Lines(first, number - 1, "".join(pieces))
        pieces = []


def forms_of(text: str) -> Iterator[Form]:
    """The text itself first, and then what every way to write it differently leads to."""
    seen, waiting = {text}, [Form(text)]
    yield waiting[0]
    for _ in range(_DEEPEST):
        found: list[Form] = []
        for form in waiting:
            for how, reads in _WAYS:
                for other in reads(form.text):
                    if other in seen or not other.strip():
                        continue
                    if len(seen) >= _MOST_FORMS:
                        return
                    seen.add(other)
                    found.append(Form(other, (*form.how, how)))
        yield from found
        waiting = found


def alike(text: str) -> Iterator[str]:
    """Words with letters of two alphabets, or with digits for letters, in one alphabet. Nobody
    reads it further: such a text says something only when it is a word that is looked for."""
    if not text.isascii():
        yield text.translate(_LOOKS_LATIN)
        yield _WORD.sub(_in_greek, text)
    if _HAS_BOTH.search(text):
        for digits in (_DIGITS, _DIGITS_WITH_L):
            yield _WORD.sub(partial(_in_letters, digits), text)


_HAS_BOTH: Final = re.compile(r"[^\W\d_][013457]|[013457][^\W\d_]")


def _in_greek(word: re.Match[str]) -> str:
    text = word[0]
    is_mixed = any(letter.isascii() for letter in text) or any("Ѐ" <= one <= "ӿ" for one in text)
    has_greek = any("\u0370" <= letter <= "\u03ff" for letter in text)
    return text.translate(_LOOKS_GREEK) if is_mixed and has_greek else text


def _in_letters(digits: dict[int, int], found: re.Match[str]) -> str:
    # A number stays one, also with a unit behind it.
    word = found[0]
    letters = sum(letter.isalpha() for letter in word)
    return word.translate(digits) if letters * 2 > len(word) else word


def sound(text: str) -> str:
    """How it sounds, roughly: `Γιάννης`, `Giannis`, `Yiannis` and `Yannis` are the same."""
    said = skeleton(text)
    for old, new in _SOUNDS:
        said = old.sub(new, said)
    return said


# ---------- the ways ----------


def _percent(text: str) -> Iterable[str]:
    if "%" in text:
        yield urllib.parse.unquote(text)
        if "+" in text:
            yield urllib.parse.unquote_plus(text)


def _html(text: str) -> Iterable[str]:
    if "&" in text:
        yield html.unescape(text)


def _escapes(text: str) -> Iterable[str]:
    if "\\" in text:
        yield _ESCAPE.sub(_escaped, text)


def _escaped(found: re.Match[str]) -> str:
    if one := found["one"]:
        return _ONE.get(one, one)
    if number := found["braced"] or found["long"]:
        return _letter(int(number, 16))
    if units := found["units"]:
        # Two of them can be one letter.
        data = bytes.fromhex(units.replace("\\u", ""))
        return data.decode("utf-16-be", "replace")
    if octal := found["octal"]:
        return _letters(bytes(int(part, 8) for part in octal.split("\\")[1:]))
    return _letters(bytes.fromhex(found["bytes"].replace("\\x", "")))


def _letter(number: int) -> str:
    return chr(number) if number < 0x110000 and not 0xD800 <= number < 0xE000 else "\ufffd"


def _letters(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("latin-1")


def _mail(text: str) -> Iterable[str]:
    if "=" in text:
        found = _MAIL.sub(lambda one: _letters(bytes.fromhex(one[0].replace("=", ""))), text)
        yield found
        if "=?" in text:
            # In the header of a mail `_` is a space.
            yield found.replace("_", " ")


def _base64(text: str) -> Iterable[str]:
    return [said for data in base64_in(text) if (said := _readable(data))]


def base64_in(text: str) -> Iterator[bytes]:
    for piece in _BASE64.findall(text):
        plain = piece.rstrip("=").replace("-", "+").replace("_", "/")
        if len(plain) % 4 == 1:
            continue
        try:
            yield base64.b64decode(plain + "=" * (-len(plain) % 4), validate=True)
        except (binascii.Error, ValueError):
            continue  # intentionally ignored: it is a word and no base64


def _hex(text: str) -> Iterable[str]:
    return [said for piece in _HEX.findall(text) if (said := _readable(bytes.fromhex(piece)))]


def _readable(data: bytes) -> str | None:
    """A text that somebody has written. Chance makes one of a few bytes, but not of a word."""
    for name in ("utf-8", "utf-16-le"):
        try:
            text = data.decode(name)
        except UnicodeDecodeError:
            # intentionally ignored: it is no text in these letters, and the next ones are tried
            continue
        odd = sum(not (one.isprintable() or one in "\n\r\t") for one in text)
        if len(text) >= 4 and odd * 20 <= len(text):
            return text
    return None


def _seen(text: str) -> Iterable[str]:
    """Without what nobody sees, and with every letter in its usual form."""
    if not text.isascii():
        usual = unicodedata.normalize("NFKC", text)
        yield "".join(one for one in usual if not _is_unseen(one))


def _is_unseen(letter: str) -> bool:
    return unicodedata.category(letter) in ("Cf", "Mn", "Me") or letter in _EMPTY


# Letters by their kind, but they are drawn as nothing.
_EMPTY: Final = "\u115f\u1160\u3164\uffa0\u2800"

_WAYS: Final[tuple[tuple[str, Callable[[str], Iterable[str]]], ...]] = (
    (UNSEEN, _seen),
    (PERCENT, _percent),
    (HTML, _html),
    (ESCAPES, _escapes),
    (MAIL, _mail),
    (BASE64, _base64),
    (HEX, _hex),
)
